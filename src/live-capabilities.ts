import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { loadSkills, stripFrontmatter, type ExtensionAPI, type ExtensionContext, type Skill } from '@earendil-works/pi-coding-agent';
import { loadMcpSelection } from './mcp-config.mjs';

type File = { path: string; sha256: string };
function skillFile(file: File) {
  const bytes = readFileSync(file.path);
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('Skill file changed');
  const { skills } = loadSkills({ cwd: process.cwd(), agentDir: process.env.PI_CODING_AGENT_DIR!, includeDefaults: false, skillPaths: [file.path] });
  if (skills.length !== 1) throw new Error('Pi did not load the skill');
  return { skill: skills[0], body: stripFrontmatter(bytes.toString('utf8')) };
}

// Pi caches its startup skill catalog. Replace the selected portion at each turn and
// resolve explicit skill commands before native expansion, without reloading other extensions.
export function installLiveCapabilities(pi: ExtensionAPI, initialMcp: File[], states: Map<string,string>, initialTools: Set<string>, hasTransport: (name: string) => boolean) {
  const initialSkills: File[] = JSON.parse(process.env.THRESHOLD_LIVE_CAPABILITIES!);
  const startupPaths = new Set(initialSkills.map(f => resolve(f.path)));
  const skills = new Map(initialSkills.map(f => [f.path, skillFile(f)]));
  const knownNames = new Set([...skills.values()].map(s => s.skill.name));
  const pendingGuidance = new Set<string>();
  let skillChanged = false;
  pi.on('before_agent_start', event => {
    if (!skillChanged) return;
    const options = event.systemPromptOptions;
    options.skills = [...options.skills.filter(s => !startupPaths.has(resolve(s.filePath))), ...[...skills.values()].map(s => s.skill)];
    options.sections.threshold_skill_selection = 'Currently attached Run skills: '+(Array.from(skills.values(), s => s.skill.name).join(', ') || 'none')
      + '. Use guidance from the current selection. Earlier detached skill text is historical context. Task and Run instructions take precedence.';
    const added = [...pendingGuidance].map(path => skills.get(path)).filter(Boolean);
    pendingGuidance.clear();
    if (added.length) return { message: { customType: 'threshold-selected-skills', display: false,
      content: added.map(s => skillText(s!.skill, s!.body)).join('\n\n') } };
  });
  function skillText(skill: Skill, body: string) {
    return `Skill ${skill.name} (references relative to ${skill.baseDir})\n${body}`;
  }
  pi.on('input', (event, ctx) => {
    const match = /^\/skill:([^\s]+)([\s\S]*)$/.exec(event.text);
    if (!skillChanged || !match || !knownNames.has(match[1])) return;
    const active = [...skills.values()].find(s => s.skill.name === match[1]);
    if (!active) { ctx.ui.notify('This Run has detached that skill.', 'warning'); return { action: 'handled' }; }
    return { action: 'transform', text: skillText(active.skill, active.body)+match[2] };
  });
  const configs = new Map(initialMcp.map(f => [f.path, loadMcpSelection([f])]));
  // The built-in MCP extension handles this event first (including closing removed
  // transports and registering/hiding tools). Await its completion for each server.
  let acknowledge: { name: string; adding: boolean; done: () => void } | undefined;
  pi.on('mcp_servers_change', event => {
    if (!acknowledge) { discovery(); return; }
    if (event.servers.some(s => s.name === acknowledge!.name) === acknowledge.adding) acknowledge.done();
  });
  async function registration(name: string, adding: boolean, change: () => void) {
    const done = new Promise<void>(r => { acknowledge = { name, adding, done: r }; });
    try { change(); await done; } finally { acknowledge = undefined; }
  }
  async function withdraw(name: string) {
    await registration(name, false, () => pi.unregisterMcpServer(name));
    const prefix = 'mcp__'+name.replaceAll('-', '_')+'__';
    if (hasTransport(name) || pi.getAllTools().some(t => t.name.startsWith(prefix) && t.exposure !== 'hidden'))
      throw new Error('MCP withdrawal could not be confirmed');
  }
  const enabledByUs = new Set<string>();
  function discovery() {
    const entries = [...configs.values()];
    const exposures = pi.getMcpServers().filter(s => s.config.enabled !== false)
      .flatMap(s => [s.config.exposure ?? 'codemode', ...Object.values(s.config.toolExposure ?? {})]);
    const active = new Set(pi.getActiveTools());
    const before = new Set(active);
    for (const [name, needed] of [
      ['codemode', exposures.includes('codemode') && !entries.some(c => c.explicitAutoEnableCodemode === false)],
      ['tool_search', exposures.includes('deferred')],
    ] as const) {
      if (needed) {
        active.add(name);
        if (!initialTools.has(name)) enabledByUs.add(name);
      }
      if (!needed && enabledByUs.delete(name)) active.delete(name);
    }
    if (active.size !== before.size || [...active].some(name => !before.has(name))) pi.setActiveTools([...active]);
  }
  let context: ExtensionContext;
  pi.on('session_start', (_event, ctx) => { context = ctx; discovery(); });
  async function apply({ action, kind, file }: {action: string; kind: string; file: File}) {
    if (kind === 'skill') {
      if (action === 'attach') {
        const added = skillFile(file);
        if ([...skills.values()].some(s => s.skill.name === added.skill.name) || pi.getCommands().some(c => c.source === 'skill' &&
          c.name === 'skill:'+added.skill.name && !startupPaths.has(resolve(c.sourceInfo.path)))) return 'failed';
        skills.set(file.path, added); knownNames.add(added.skill.name); pendingGuidance.add(file.path);
      } else { skills.delete(file.path); pendingGuidance.delete(file.path); }
      skillChanged = true;
      return 'applied';
    }
    const attaching = action === 'attach';
    const config = attaching ? loadMcpSelection([file]) : configs.get(file.path);
    if (!config) return 'failed';
    if (attaching && config.servers.some(e => pi.getMcpServers().some(s => s.name.replaceAll('-', '_') === e.name.replaceAll('-', '_')))) return 'failed';
    const registered: string[] = [];
    const previouslyActive = new Set(pi.getActiveTools());
    try {
      for (const entry of config.servers) {
        if (attaching) {
          states.delete(entry.name);
          await registration(entry.name, true, () => pi.registerMcpServer(entry.name, entry.config));
          registered.push(entry.name);
          if (entry.config.enabled !== false && !['initialized','tools_discovered'].includes(states.get(entry.name) ?? '')) throw new Error('MCP discovery failed');
        } else await withdraw(entry.name);
      }
      if (attaching) configs.set(file.path, config); else configs.delete(file.path);
      discovery();
      return 'applied';
    } catch {
      if (!attaching) return 'unconfirmed';
      try {
        for (const name of registered.reverse()) await withdraw(name);
        configs.delete(file.path);
        for (const name of ['tool_search', 'codemode']) {
          if (!previouslyActive.has(name) && pi.getActiveTools().includes(name)) enabledByUs.add(name);
        }
        discovery();
      } catch { return 'unconfirmed'; }
      return 'failed';
    }
  }
  const receive = async (msg: any) => {
    if (msg?.type !== 'threshold_capabilities') return;
    let status;
    try { status = context?.isIdle() && !context.hasPendingMessages() ? await apply(msg.change) : 'failed'; }
    catch { status = 'failed'; }
    process.send?.({ type: 'threshold_capabilities_result', id: msg.id, result: { status,
      skills: Array.from(skills.values(), s => ({ name: 'skill:'+s.skill.name, source: 'skill', sourceInfo: { path: s.skill.filePath } })) } });
  };
  process.on('message', receive);
  pi.on('session_shutdown', event => {
    process.off('message', receive);
    if (event.reason !== 'quit') process.send?.({ type: 'threshold_capabilities_reset' });
  });
}
