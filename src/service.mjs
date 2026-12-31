import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs';
import { resolve, join, isAbsolute } from 'node:path';
import { openStore } from './store.mjs';
import { git, observeGit, worktreePath } from './git.mjs';
import { startPi } from './pi.mjs';
import { selectCapabilities, changeCapability } from './capabilities.mjs';
import { liveActivity } from './run-live.mjs';
import { checkModel, modelChoices } from './pi-config.mjs';
import { runtimeError } from './runtime-error.mjs';
import { runSettings, validateModelSettings, observedModelSettings } from './run-settings.mjs';
import { executionSettings, defaultTurnTimeoutSeconds } from './execution.mjs';
import { interactiveTurns } from './interactive-turns.mjs';
import { evidenceRecorder, peerStatus, runSignals } from './run-signals.mjs';
import { runGoal } from './run-goal.mjs';

// Capture once. The package on disk can be upgraded under a running daemon.
const serviceVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const problem = (status, message) => Object.assign(new Error(message), { status });
function requestEnd(job, source) {
  if (job.stopReason) return;
  const idle = job.interactive && job.ready && job.phase === 'waiting for input' && !job.inputPending && !job.awaitingStart && !(job.queued > 0);
  job.stopReason = `${source}${idle ? '_idle' : ''}`;
  job.goal?.pause(source, 'The Run is stopping.');
  job.cancelled = true; job.ready = false; job.phase = 'stopping'; job.endRequested();
}
async function stopJob(job, source) {
  if (!job?.active) return;
  requestEnd(job, source);
  await job.worker?.stop();
  await job.done;
}
const text = (value, name, max = 12000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw problem(400, `Invalid ${name}`);
  return value;
};
const target = value => {
  if (!['staging', 'preview'].includes(value)) throw problem(400, 'Supported fake targets: staging, preview');
  return value;
};
const taskStatus = value => {
  if (!['in_progress', 'done'].includes(value)) throw problem(400, 'Task status must be in_progress or done');
  return value;
};
const pageNumber = (value, fallback, min, max) => {
  const n = value === null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw problem(400, 'Invalid message cursor or limit');
  return n;
};
async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw problem(415, 'Expected application/json');
  let bytes = 0; const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 24000) throw problem(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch { throw problem(400, 'Expected a JSON object'); }
}

async function updateCapabilities(store, runId, job, action, kind, selectedPath) {
  if (!['attach','detach'].includes(action) || !['skill','mcp'].includes(kind)) throw problem(400, 'Choose attach/detach and skill/mcp');
  text(selectedPath, 'path', 4096);
  if (!isAbsolute(selectedPath)) throw problem(400, 'An absolute local file path is required');
  if (!job?.interactive || !job.ready || job.phase !== 'waiting for input' || job.cancelled || job.stopping || job.inputPending ||
    job.awaitingStart || job.queued || job.capChanging || job.capUnconfirmed) throw problem(409, 'Capability changes require an idle interactive Run with confirmed state');
  let change;
  try { change = changeCapability(job.capabilities, action, kind, selectedPath); }
  catch {
    const attempt = store.beginCapabilityChange(runId, action, kind, selectedPath);
    store.finishCapabilityChange(attempt, 'failed');
    throw problem(400, 'Invalid capability selection; check the absolute path, contents, namespace and selected file hashes');
  }
  if (!change.changed) return { ...store.run(runId), changed: false };
  const attempt = store.beginCapabilityChange(runId, action, kind, change.file.path);
  job.capChanging = true; job.nextCaps = change.selection;
  try {
    const result = await job.worker.changeCapability({ action, kind, file: change.file });
    if (result?.status === 'failed') {
      store.finishCapabilityChange(attempt, 'failed');
      throw problem(422, 'Worker could not apply the selection; check skill names or MCP configuration and connectivity');
    }
    if (result?.status !== 'applied') throw new Error('Worker result unconfirmed');
    store.finishCapabilityChange(attempt, 'applied', change.selection);
    job.capabilities = change.selection;
    job.capModified = true;
    job.observation.availableSkills = result.skills;
    job.live.add('notice', { text: `${kind} ${action} applied: ${change.file.path}. Effective on the next turn.` });
    return { ...store.run(runId), changed: true };
  } catch (error) {
    if (error.status === 422) throw error;
    job.capUnconfirmed = true;
    job.goal?.pause('capability_unconfirmed', 'Inspect the Run capability change.');
    job.observation.capabilityState = 'unconfirmed';
    job.live.add('error', { text: 'Capability change unconfirmed. Inspect the Run before stopping it.' });
    throw problem(502, 'Capability change unconfirmed. Further prompts are paused; inspect the Run and stop it before starting fresh.');
  } finally {
    job.capChanging = false; job.nextCaps = undefined;
    const selected = new Set(job.capabilities.mcp.flatMap(f => f.servers.map(s => s.name)));
    for (const name of Object.keys(job.observation.mcp ?? {})) {
      if (!selected.has(name)) delete job.observation.mcp[name];
    }
    job.turns?.schedule();
  }
}

// Single local service, explicit routes, one DB writer. No generic operation dispatcher.
export async function startService({ home, agentDir, port = 8765, workerFactory = startPi }) {
  home = resolve(home); agentDir = resolve(agentDir);
  mkdirSync(home, { recursive: true });
  const lockPath = join(home, 'server.lock');
  let lock;
  try { lock = openSync(lockPath, 'wx'); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Service lock exists: ${lockPath}. Check its PID and any old worker before removing a stale lock.`);
    throw error;
  }
  const startedAt = new Date().toISOString();
  writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt })); closeSync(lock);
  let store, server, url, shuttingDown = false, closing;
  const jobs = new Map(), tokens = new Map();
  const infoPath = join(home, 'server.json');
  const keyPath = join(home, 'human.key');
  let humanKey;
  try {
    try { humanKey = readFileSync(keyPath, 'utf8').trim(); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      humanKey = randomBytes(32).toString('hex');
      writeFileSync(keyPath, humanKey, { flag: 'wx', mode: 0o600 });
    }
    if (!/^[a-f0-9]{64}$/.test(humanKey)) throw new Error('Invalid Human client credential file');
    const context = (taskId, workspace) => {
      const state = store.context(taskId);
      const path = workspace ?? state.project.repo_path;
      return { ...state, currentGit: { ...observeGit(path), workspace_path: path }, controlled: store.controlledState(taskId) };
    };
    const runCounts = () => ({ unsettled: store.unsettledRunCount(), started: store.runCount() });
    const resources = () => ({ ...runCounts(), scope: 'all Runs in this service home, including history', defaultTurnTimeoutSeconds,
      // Legacy JSON fields: null indicates that no limit applies.
      maxParallelRuns: null, maxRuns: null, remainingStarts: null });
    const board = (projectId, query) => ({ ...store.board(projectId, query), resources: resources() });
    // Project observations only. Do not mutate saved execution settings or
    // infer that releasing this Run's reservation makes the worktree free now.
    const agentRun = run => ({
      ...run,
      execution: run.execution && { ...run.execution, wakeOnPeer: Boolean(run.execution.wakeOnPeer) },
      workspaceHeldByRun: ['starting','running'].includes(run.status) || (run.status === 'unknown' && !run.workspace_recovery),
    });
    const agentContext = (id, workspace) => {
      const state = context(id, workspace);
      return { ...state, serviceVersion, recentRuns: state.recentRuns.map(agentRun) };
    };
    const sameProjectTask = (run, taskId) => {
      if (store.task(taskId).project_id !== store.task(run.task_id).project_id) throw problem(403, 'Task belongs to another Project');
      return taskId;
    };
    function sendMessage(taskId, data, run) {
      const saved = store.sendMessage(taskId, text(data.body, 'body', 6000), run?.id, data.targetRunId, data.replyToMessageId);
      if (saved.target_run_id) jobs.get(saved.target_run_id)?.turns?.schedule();
      return saved;
    }
    function assessTask(id, data, runId) {
      const task = store.updateTaskStatus(id, taskStatus(data.status), text(data.note, 'note', 3000), runId);
      if (task.status === 'done') {
        for (const job of jobs.values()) if (job.taskId === id) job.goal?.pause('task_done', 'The Task is marked done.');
      }
      return task;
    }
    function freshDraft(run) {
      const job = jobs.get(run.id);
      if (!job?.active || !job.interactive || !job.ready || job.stopping || job.cancelled || job.capChanging || job.capUnconfirmed)
        throw problem(409, 'Fresh requires a live interactive Run with a confirmed configuration.');
      const task = store.task(run.task_id);
      const draft = { previousRunId: run.id, taskId: task.id, taskTitle: task.title, revision: task.revision,
        provider: run.provider, model: run.model, modelSettings: run.modelSettings.requested, workspacePath: run.workspace_path,
        wakeOnPeer: Boolean(run.execution.wakeOnPeer), peerWakeLimit: run.execution.peerWakeLimit, capabilities: run.capabilities };
      return { ...draft, confirmation: createHash('sha256').update(JSON.stringify(draft)).digest('hex') };
    }
    // Actor and reviewed replacement are service-derived, never launch payload fields.
    async function launch(taskId, { provider, model, objective = null, skills, extensions, workspacePath: workspace,
      interactive = false, modelSettings: settings, turnTimeoutSeconds, mcp, wakeOnPeer = false,
      peerWakeLimit, notifyOnEnd = false }, startedBy = null, replacement) {
      if (typeof interactive !== 'boolean') throw problem(400, 'interactive must be a boolean');
      if (typeof wakeOnPeer !== 'boolean' || (wakeOnPeer && (!interactive || startedBy)))
        throw problem(400, 'wakeOnPeer requires a client-started interactive Run');
      let requested, execution;
      try { requested = runSettings(settings); execution = executionSettings(interactive, turnTimeoutSeconds); } catch (error) { throw problem(400, error.message); }
      if (peerWakeLimit !== undefined && (!wakeOnPeer || !Number.isSafeInteger(peerWakeLimit) || peerWakeLimit < 1))
        throw problem(400, 'peerWakeLimit requires wakeOnPeer and a positive integer');
      if (typeof notifyOnEnd !== 'boolean' || (notifyOnEnd && (!startedBy || interactive ||
          !jobs.get(startedBy)?.active || jobs.get(startedBy).stopping || !store.run(startedBy)?.execution?.wakeOnPeer)))
        throw problem(400, 'notifyOnEnd requires an interactive starter with wakeOnPeer enabled');
      if (notifyOnEnd) execution.notifyOnEnd = true;
      if (wakeOnPeer) execution.wakeOnPeer = true;
      if (peerWakeLimit !== undefined) execution.peerWakeLimit = peerWakeLimit;
      const project = store.project(store.task(taskId).project_id);
      if (project.archived_at) throw problem(409, `Project is archived. Run threshold project restore ${project.id} before starting new work.`);
      // A selected Pi extension may register its own provider/auth at startup.
      // Let Pi resolve that path; generic preflight cannot assume its semantics.
      if (workerFactory === startPi && !extensions?.length) {
        try { validateModelSettings(await checkModel(agentDir, provider, model), requested, join(agentDir, 'models.json')); }
        catch (error) { throw problem(400, error.message); }
      }
      if (notifyOnEnd && (!jobs.get(startedBy)?.active || jobs.get(startedBy).cancelled || jobs.get(startedBy).stopping))
        throw problem(409, 'The starter is stopping or already ended.');
      // Worktree checks and insertion below stay synchronous after model preflight.
      const state = store.context(taskId);
      let repo;
      try { repo = worktreePath(state.project.repo_path, workspace); }
      catch { throw problem(400, 'Workspace must be a worktree root of the Project Git repository'); }
      if (!replacement && store.worktreeOccupied(repo))
        throw problem(409, 'A worker is active or its exit is unknown in this worktree; inspect it or use another worktree');
      let capabilities;
      try { capabilities = selectCapabilities(skills, extensions, mcp); }
      catch { throw problem(400, 'Invalid capability selection: use existing absolute local skill/extension/MCP file paths; MCP files require valid mcpServers entries with unique server names'); }
      if (replacement) {
        const old = store.run(replacement.previousRunId), job = jobs.get(old.id);
        if (freshDraft(old).confirmation !== replacement.confirmation || JSON.stringify(capabilities) !== JSON.stringify(old.capabilities))
          throw problem(409, 'Task or capability selection changed. Review /fresh again and verify the selected files.');
        if (job.phase !== 'waiting for input' || job.inputPending || job.awaitingStart || job.queued)
          throw problem(409, 'Wait for this Run to finish its current turn before confirming /fresh.');
        await stopJob(job, 'client_stop');
        const stopped = store.run(old.id);
        if (stopped.status !== 'ended' || stopped.error || stopped.exit_code !== 0 || shuttingDown || store.worktreeOccupied(repo))
          throw problem(409, 'The previous Run was stopped. Inspect its exit and workspace before starting another Run.');
      }
      // All launch routes reserve the worktree with this durable insert.
      const run = store.startRun(taskId, provider, model, objective, capabilities, repo, startedBy, requested, execution, replacement?.previousRunId);
      const token = randomBytes(32).toString('hex');
      let endRequested;
      const end = new Promise(resolve => { endRequested = resolve; });
      const job = { active: true, taskId, repo, worker: null, done: null, interactive, ready: false, phase: 'starting',
        endRequested, recorder: evidenceRecorder(repo), live: liveActivity(), inputPending: false,
        observation: { source: 'runtime_events_in_memory', toolCalls: 0, toolNames: [], checkpointRead: null, agentEnd: false } };
      job.capabilities = capabilities;
      if (interactive) {
        job.goal = runGoal(store, run, job);
        job.turns = interactiveTurns(store, run.id, job, wakeOnPeer, peerWakeLimit);
      }
      jobs.set(run.id, job); tokens.set(token, run);
      job.done = (async () => {
        let error, settingsFailed = false, settingsFailure, stage = 'runtime startup', exit = { code: null };
        try {
          job.worker = workerFactory({ cwd: job.repo, agentDir, provider, model, capabilities, interactive, modelSettings: requested,
            env: { THRESHOLD_SERVICE_URL: url, THRESHOLD_RUN_TOKEN: token },
            onEvent(event) {
              if (event.type === 'threshold_capabilities_reset' && (job.capModified || job.capChanging)) {
                job.capUnconfirmed = true;
                job.goal?.pause('capability_unconfirmed', 'Pi replaced its extension runtime.');
                job.observation.capabilityState = 'unconfirmed';
                job.live.add('error', { text: 'Pi replaced its extension runtime; live capability state is unconfirmed. Inspect before stopping this worker.' });
              }
              if (event.type === 'threshold_mcp' && (job.nextCaps ?? job.capabilities).mcp.some(file => file.servers.some(server => server.name === event.name))
                && ['selected', 'disabled', 'connecting', 'initialized', 'tools_discovered', 'connection_error', 'disconnected', 'closed'].includes(event.state)) {
                job.observation.mcp ??= Object.create(null);
                job.observation.mcp[event.name] = { state: event.state,
                  toolCount: Number.isSafeInteger(event.toolCount) && event.toolCount >= 0 ? event.toolCount : 0,
                  observedAt: new Date().toISOString() };
              }
              if (event.type === 'extension_error' && event.event === 'session_start') settingsFailed = true;
              const cleanupAbort = event.type === 'message_end' && event.message?.stopReason === 'aborted' && (job.cancelled || job.stopping);
              // Retain any public partial reply, but do not render our own cleanup as a new model failure.
              if (!cleanupAbort) job.recorder.observe(event);
              job.live.observe(cleanupAbort ? { ...event, message: { ...event.message, stopReason: undefined } } : event);
              if (event.type === 'agent_start' && !job.cancelled) { job.awaitingStart = false; job.phase = 'working'; }
              if (event.type === 'agent_settled' && !job.cancelled) {
                job.awaitingStart = false;
                if (event.aborted && !job.stopping)
                  error ??= 'Pi reported model turn aborted; inspect project state before continuing';
                job.phase = interactive ? 'waiting for input' : 'settled';
                if (!interactive) job.ready = false;
                if (event.aborted) {
                  job.turns?.pausePeers('turn_aborted'); job.goal?.pause('turn_aborted', 'Pi reported an aborted turn.');
                } else job.goal?.settle(job.turns.peerAvailable());
                job.turns?.schedule();
              }
              if (event.type === 'queue_update') {
                job.queued = (event.steering?.length ?? 0) + (event.followUp?.length ?? 0);
                job.turns?.schedule();
              }
              if (event.type === 'tool_execution_start') {
                job.observation.toolCalls++;
                if (!job.observation.toolNames.includes(event.toolName) && job.observation.toolNames.length < 32)
                  job.observation.toolNames.push(event.toolName);
              }
              if (event.type === 'tool_execution_end' && event.toolName === 'read_task' && !event.isError)
                job.observation.checkpointRead = event.result?.details?.checkpoint?.id ?? null;
              if (event.type === 'agent_end') job.observation.agentEnd = true;
              if (event.type === 'message_end' && event.message?.stopReason === 'length')
                job.goal?.pause('limit_reached', 'Pi reached the output limit.');
              if (event.type === 'message_end' && ['error', 'aborted'].includes(event.message?.stopReason)
                && !cleanupAbort) {
                job.turns?.pausePeers('model_'+event.message.stopReason);
                job.goal?.pause('model_'+event.message.stopReason, runtimeError(event.message.errorMessage));
                error ??= `Pi reported model turn ${event.message.stopReason}: ${runtimeError(event.message.errorMessage)}; inspect project state before continuing`;
              }
            } });
          const native = await job.worker.request('get_state');
          if (!native?.sessionId) throw new Error('Pi did not return a sessionId');
          stage = 'Run settings';
          try {
            const effective = observedModelSettings(native, requested, join(agentDir, 'models.json'));
            if (settingsFailed && Object.keys(requested).length) throw new Error('A Pi startup extension failed; Run settings could not be verified. No model turn started');
            store.recordModelSettings(run.id, effective);
          } catch (caught) { settingsFailure = caught.message; throw caught; }
          store.running(run.id, native.sessionId);
          if (capabilities.skills.length) {
            stage = 'capability catalog loading';
            const { commands } = await job.worker.request('get_commands');
            job.observation.availableSkills = commands.filter(command => command.source === 'skill');
            const loadedPaths = job.observation.availableSkills.map(command => command.sourceInfo?.path);
            if (capabilities.skills.some(file => !loadedPaths.includes(file.path)))
              throw new Error('Pi did not load the selected skill catalog');
          }
          stage = 'model turn';
          job.ready = true; job.phase = 'working';
          if (!shuttingDown && !job.cancelled) await job.worker.turn(
            'Call read_task first. Follow its task instructions and use the checkpoint to orient yourself. '
            + (capabilities.skills.length ? `Then read the SKILL.md files explicitly selected for this Run: ${JSON.stringify(capabilities.skills.map(file => file.path))}. Apply their relevant guidance; explicit task/objective instructions take precedence. A skill is guidance, not approval or a requirement to invent changes. ` : '')
            + 'If the task inbox has messages, use read_messages to read them. They are collaboration inputs: check claims against the project, and disagree when appropriate. '
            + (objective ? `This Run's work objective is: ${JSON.stringify(objective)}. Work toward that objective; a single function edit need not end the Run. `
              : 'Choose and complete a useful next increment based on the current task state. ')
            + 'Re-observe Git status/diff and relevant files before editing; the checkpoint is an Agent summary, not current truth. '
            + 'Run the relevant check, then save_checkpoint with what changed, the actual check result, open issues and next step. '
            + 'Use update_task_status explicitly if your assessment of the whole Task changes; finishing a Run objective alone does not mean the Task is done. '
            + 'A Task marked done can be reopened as in_progress if work remains. Task status is a work assessment, not Human approval. '
            + 'Do not push. Ordinary work needs no deployment decision. If you cannot finish the objective, record the remaining work honestly before ending.'
            + (interactive ? ' This is an interactive Run. After each useful increment, save a meaningful checkpoint and reply to the user. You may ask questions and wait for another input. Conversation is temporary and is not a Human Decision; use the existing controlled-operation route.' : ''), (execution.turnTimeoutSeconds ?? 0) * 1000);
          if (interactive && !shuttingDown && !job.cancelled) {
            // An idle interactive worker still holds its worktree.
            await Promise.race([end, job.worker.closed ?? new Promise(() => {})]);
          }
        } catch (caught) {
          // Provider errors can contain credentials. Do not persist raw provider output.
          const reason = settingsFailure ?? runtimeError(caught);
          if (caught.code === 'THRESHOLD_TURN_TIMEOUT') job.stopReason ??= 'timeout';
          if (!job.cancelled) error ??= `${stage}: ${reason}. ${caught.code === 'THRESHOLD_TURN_TIMEOUT' ? 'Choose --turn-timeout SECONDS on a new background Run if more time is needed.' : stage === 'runtime startup' ? 'Check Pi installation and agent-dir.' : stage === 'capability catalog loading' ? 'Check selected skill/extension paths and compatibility.' : 'Check provider/model configuration and runtime availability.'} Re-observe project state before continuing.`;
        } finally {
          job.ready = false; job.stopping = true;
          job.goal?.pause('worker_exit', 'The worker is ending.');
          if (job.worker) {
            exit = await job.worker.stop();
            await job.turns?.draining();
            if (exit.forced || exit.partialFrame || exit.code !== 0) error ??= 'Pi exit was abnormal; descendant/effect state is not established';
          }
          if (job.stopReason && !job.stopReason.endsWith('_idle') && job.stopReason !== 'timeout')
            error ??= `Run interrupted by ${job.stopReason === 'client_stop' ? 'client stop' : 'service shutdown'} while not idle; inspect workspace before continuing`;
          store.endRun(run.id, exit, error, job.stopReason, job.recorder.snapshot(job.observation.toolCalls, true));
          job.active = false; tokens.delete(token);
          job.phase = 'ended';
          if (notifyOnEnd && !shuttingDown) jobs.get(startedBy)?.turns?.schedule();
          // Bound transient runtime metadata; durable Run rows remain available in SQLite.
          if (jobs.size > 64) for (const [id, old] of jobs) { if (!old.active && id !== run.id) { jobs.delete(id); break; } }
        }
      })();
      return run;
    }
    server = createServer(async (req, res) => {
      const reply = (status, value) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(value));
      };
      try {
        if (shuttingDown) throw problem(503, 'Service is shutting down');
        // Local CLI service; no browser/CORS interface. Actor comes from the credential, never JSON.
        if (req.headers.origin) throw problem(403, 'Browser requests are not supported');
        // A loopback bind alone does not reject a foreign hostname resolving to it.
        const servicePort = server.address().port;
        const hosts = [`127.0.0.1:${servicePort}`, `localhost:${servicePort}`, ...(servicePort === 80 ? ['127.0.0.1', 'localhost'] : [])];
        const hostHeaders = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === 'host');
        if (hostHeaders.length !== 1 || !hosts.includes(req.headers.host?.toLowerCase())) throw problem(403, 'Host must match this local service address');
        if (!req.url.startsWith('/') || req.url.startsWith('//')) throw problem(400, 'Use a local relative request path');
        const requestUrl = new URL(req.url, 'http://localhost');
        const path = requestUrl.pathname;
        const readCheckpoints = taskId => store.readCheckpoints(taskId, {
          id: requestUrl.searchParams.get('id'), before: requestUrl.searchParams.get('before'),
          limit: pageNumber(requestUrl.searchParams.get('limit'), 10, 1, 20) });
        const readMessages = taskId => store.readMessages(taskId,
          pageNumber(requestUrl.searchParams.get('after'), 0, 0, Number.MAX_SAFE_INTEGER),
          pageNumber(requestUrl.searchParams.get('limit'), 10, 1, 20));
        const method = req.method;
        if (path.startsWith('/agent/')) {
          const run = tokens.get(req.headers.authorization?.replace(/^Bearer /, ''));
          if (!run) throw problem(401, 'Active run credential required');
          if (method === 'GET' && path === '/agent/task-instructions') {
            const { revision, instructions } = store.task(run.task_id);
            return reply(200, { revision, instructions, plan: store.plans.current(run.task_id), goalTurnId: jobs.get(run.id)?.goal?.turnId() ?? null });
          }
          if (method === 'POST' && path === '/agent/goal/report') {
            const { turnId, outcome, note, taskRevision } = await body(req);
            const goal = jobs.get(run.id)?.goal;
            if (!goal) throw problem(409, 'No active goal turn for this Run.');
            return reply(200, goal.report(turnId, outcome, note, taskRevision));
          }
          if (method === 'POST' && path === '/agent/task/plan') {
            const data = await body(req);
            if (!jobs.get(run.id)?.active || jobs.get(run.id).cancelled) throw problem(409, 'This Run is stopping or ended.');
            const proposal = store.plans.propose(run.task_id, run.id, data);
            jobs.get(run.id).goal?.pause('plan_selection_required', 'Plan options are ready for the operator to choose.');
            return reply(200, proposal);
          }
          if (method === 'GET' && path === '/agent/task') {
            const current = store.run(run.id);
            return reply(200, { ...agentContext(run.task_id, run.workspace_path),
              currentRun: { ...agentRun(current), peerWake: peerStatus(store, current, jobs.get(run.id)) } });
          }
          if (method === 'GET' && path === '/agent/project/board') {
            const taskId = requestUrl.searchParams.get('taskId');
            if (taskId) {
              if (['view','taskIds','since'].some(k => requestUrl.searchParams.has(k))) throw problem(400, 'Read a Task or a Board, not both.');
              sameProjectTask(run, taskId);
              return reply(200, { ...agentContext(taskId, taskId === run.task_id ? run.workspace_path : undefined), messages: readMessages(taskId) });
            }
            return reply(200, board(store.task(run.task_id).project_id, requestUrl.searchParams));
          }
          if (method === 'POST' && path === '/agent/project/tasks') {
            const data = await body(req);
            return reply(201, store.createTask(store.task(run.task_id).project_id, text(data.title, 'title', 300), text(data.instructions, 'instructions')));
          }
          if (method === 'POST' && path === '/agent/project/runs') {
            const data = await body(req);
            const taskId = sameProjectTask(run, text(data.taskId, 'taskId'));
            return reply(202, await launch(taskId, { ...data, interactive: false,
              provider: data.provider === undefined ? run.provider : text(data.provider, 'provider', 100),
              model: data.model === undefined ? run.model : text(data.model, 'model', 200),
              objective: text(data.objective, 'objective', 6000), workspacePath: text(data.workspacePath, 'workspacePath') }, run.id));
          }
          const projectRun = path.match(/^\/agent\/project\/runs\/([^/]+)$/);
          if (method === 'GET' && projectRun) {
            const selected = store.run(projectRun[1]);
            if (!selected) throw problem(404, 'Run not found');
            sameProjectTask(run, selected.task_id);
            return reply(200, { ...agentRun(selected), ...runSignals(store, selected, jobs.get(selected.id)), currentGit: { ...observeGit(selected.workspace_path), workspace_path: selected.workspace_path }, runtimeObservation: jobs.get(selected.id)?.observation });
          }
          if (path === '/agent/messages' && method === 'GET') return reply(200, readMessages(run.task_id));
          if (path === '/agent/messages' && method === 'POST') {
            const data = await body(req);
            const recipient = data.targetRunId === undefined ? null : store.run(text(data.targetRunId, 'targetRunId', 36));
            const taskId = sameProjectTask(run, data.taskId === undefined ? recipient?.task_id ?? run.task_id : text(data.taskId, 'taskId', 36));
            const saved = sendMessage(taskId, data, run);
            // Ordinary Task notes return the exact record a later inbox read sees.
            if (!recipient) return reply(201, saved);
            // This synchronous snapshot precedes the scheduled dispatch. A
            // stored message does not imply a model turn or even an attempt.
            const recipientWake = peerStatus(store, recipient, jobs.get(recipient.id));
            return reply(201, { ...saved, messageStored: true, recipientStatus: recipient.status,
              recipientWake: { wakeOnPeer: recipientWake.wakeOnPeer, eligible: recipientWake.eligible,
                blockedReason: recipientWake.blockedReason, remainingWakes: recipientWake.remainingWakes } });
          }
          if (method === 'GET' && path === '/agent/checkpoints')
            return reply(200, readCheckpoints(sameProjectTask(run, requestUrl.searchParams.get('taskId') ?? run.task_id)));
          if (method === 'GET' && path === '/agent/run-signals')
            return reply(200, { serviceVersion, ...runSignals(store, store.run(run.id), jobs.get(run.id)) });
          if (method === 'POST' && path === '/agent/checkpoints') {
            const data = await body(req);
            return reply(201, store.checkpoint(run.task_id, run.id, text(data.summary, 'summary'), observeGit(jobs.get(run.id).repo)));
          }
          if (method === 'POST' && path === '/agent/fake-deploy') {
            const result = store.fakeDeploy(run.task_id, target((await body(req)).target));
            if (result.block) jobs.get(run.id)?.goal?.pause(result.status === 'ASK' ? 'approval_required' : 'denied', result.block.reason);
            return reply(200, result);
          }
          if (method === 'POST' && path === '/agent/task/status') {
            const data = await body(req);
            return reply(200, assessTask(run.task_id, data, run.id));
          }
          throw problem(404, 'Agent route not found');
        }
        if (path === '/human/decisions' && method === 'POST') {
          if (req.headers.authorization !== `Bearer ${humanKey}`) throw problem(401, 'Human client credential required');
          const data = await body(req);
          if (!['allow', 'deny'].includes(data.decision)) throw problem(400, 'Expected allow or deny');
          return reply(200, store.decide(text(data.taskId, 'taskId'), target(data.target), data.decision));
        }
        // Compact index only; full Task detail stays on GET /tasks/:id.
        if (method === 'GET' && path === '/status') {
          const includeArchived = requestUrl.searchParams.get('includeArchived');
          if (includeArchived !== null && !['true', 'false'].includes(includeArchived)) throw problem(400, 'includeArchived must be true or false');
          // Keep the status index (also used by status --all --json) unchanged.
          res.setHeader('X-Threshold-Version', serviceVersion);
          res.setHeader('X-Threshold-Instance', `${process.pid}/${startedAt}`);
          return reply(200, { ...store.statusIndex(includeArchived === 'true'), runCounts: runCounts() });
        }
        if (method === 'GET' && path === '/models') {
          try { return reply(200, await modelChoices(agentDir)); }
          catch (error) { throw problem(400, error.message); }
        }
        if (method === 'GET' && path === '/lookup') {
          const kind = requestUrl.searchParams.get('kind'), prefix = requestUrl.searchParams.get('prefix');
          const projectId = requestUrl.searchParams.get('projectId');
          if (!['project', 'task', 'run'].includes(kind) || !/^[a-f0-9-]{1,36}$/i.test(prefix ?? '')) throw problem(400, 'Use kind=project|task|run and a hexadecimal ID prefix');
          if (projectId && !store.project(projectId)) throw problem(404, 'Project not found');
          return reply(200, store.lookup(kind, prefix.toLowerCase(), projectId));
        }
        const projectBoard = path.match(/^\/projects\/([^/]+)\/board$/);
        if (method === 'GET' && projectBoard) return reply(200, board(projectBoard[1], requestUrl.searchParams));
        const projectArchive = path.match(/^\/projects\/([^/]+)\/(archive|restore)$/);
        if (method === 'POST' && projectArchive) {
          await body(req);
          if (projectArchive[2] === 'archive' && [...jobs.entries()].some(([id, job]) => job.active && store.task(store.run(id).task_id).project_id === projectArchive[1]))
            throw problem(409, 'Project still has an active worker. Stop it before archiving. No worker was stopped.');
          return reply(200, projectArchive[2] === 'archive' ? store.archiveProject(projectArchive[1]) : store.restoreProject(projectArchive[1]));
        }
        if (method === 'POST' && path === '/projects') {
          const data = await body(req);
          const repo = realpathSync(text(data.repoPath, 'repoPath'));
          if (realpathSync(git(repo, 'rev-parse', '--show-toplevel')) !== repo) throw problem(400, 'Use the Git worktree root');
          return reply(201, store.createProject(text(data.name, 'name', 200), repo));
        }
        if (method === 'POST' && path === '/tasks') {
          const data = await body(req);
          if (!store.project(text(data.projectId, 'projectId'))) throw problem(404, 'Project not found');
          return reply(201, store.createTask(data.projectId, text(data.title, 'title', 300), text(data.instructions, 'instructions')));
        }
        const taskRoute = path.match(/^\/tasks\/([^/]+)(\/(?:runs|status|messages|revisions|plan|checkpoints))?$/);
        if (taskRoute && method === 'GET' && !taskRoute[2]) return reply(200, context(taskRoute[1]));
        if (taskRoute?.[2] === '/checkpoints' && method === 'GET') return reply(200, readCheckpoints(taskRoute[1]));
        if (taskRoute?.[2] === '/plan') {
          const task = store.task(taskRoute[1]);
          if (method === 'GET') return reply(200, { revision: task.revision, ...store.plans.review(task.id) });
          if (method === 'POST') {
            if (req.headers.authorization !== `Bearer ${humanKey}`) throw problem(403, 'Local operator credential required to choose a plan');
            return reply(200, store.plans.choose(task.id, await body(req)));
          }
        }
        if (taskRoute?.[2] === '/revisions') {
          if (method === 'GET') return reply(200, { revisions: store.taskRevisions(taskRoute[1],
            pageNumber(requestUrl.searchParams.get('after'), 0, 0, Number.MAX_SAFE_INTEGER), pageNumber(requestUrl.searchParams.get('limit'), 10, 1, 20)) });
          if (method === 'POST') {
            if (req.headers.authorization !== `Bearer ${humanKey}`) throw problem(403, 'Local operator credential required');
            const data = await body(req);
            if (!Number.isSafeInteger(data.expectedRevision) || data.expectedRevision < 1) throw problem(400, 'A positive expectedRevision is required');
            return reply(200, store.reviseTask(taskRoute[1], data.expectedRevision, text(data.instructions, 'instructions')));
          }
        }
        if (taskRoute?.[2] === '/messages') {
          const run = tokens.get(req.headers.authorization?.replace(/^Bearer /, ''));
          if (run) sameProjectTask(run, taskRoute[1]);
          if (method === 'GET') return reply(200, readMessages(taskRoute[1]));
          if (method === 'POST') return reply(201, sendMessage(taskRoute[1], await body(req), run));
        }
        if (taskRoute?.[2] === '/status' && method === 'POST') {
          const data = await body(req);
          // Local clients can update ordinary project state; an Agent credential keeps its real source.
          const run = tokens.get(req.headers.authorization?.replace(/^Bearer /, ''));
          if (run && run.task_id !== taskRoute[1]) throw problem(403, 'Run credential belongs to another task');
          return reply(200, assessTask(taskRoute[1], data, run?.id));
        }
        if (taskRoute?.[2] === '/runs' && method === 'POST') {
          const data = await body(req);
          const run = tokens.get(req.headers.authorization?.replace(/^Bearer /, ''));
          if (run) sameProjectTask(run, taskRoute[1]);
          return reply(202, await launch(taskRoute[1], { ...data,
            provider: text(data.provider, 'provider', 100), model: text(data.model, 'model', 200),
            objective: data.objective === undefined ? null : text(data.objective, 'objective', 6000) }, run?.id));
        }
        const runRoute = path.match(/^\/runs\/([^/]+)(\/(?:stop|live|input|recover|capabilities|fresh|goal|collaboration))?$/);
        if (runRoute) {
          const run = store.run(runRoute[1]), job = jobs.get(runRoute[1]);
          if (!run) throw problem(404, 'Run not found');
          if (method === 'GET' && runRoute[2] === '/collaboration')
            return reply(200, store.collaboration(run.id, requestUrl.searchParams.get('before')));
          if (runRoute[2] === '/goal') {
            if (method === 'GET') return reply(200, run.execution?.goal ?? { status: 'off', turns: 0 });
            if (method === 'POST') {
              if (req.headers.authorization !== `Bearer ${humanKey}`) throw problem(403, 'Local operator credential required to control goal mode.');
              const data = await body(req);
              if (!job?.goal || !job.active || job.cancelled || job.stopping) throw problem(409, 'Goal mode requires a live interactive Run.');
              if (data.action === 'start') return reply(200, job.goal.start());
              if (data.action !== 'pause') throw problem(400, 'Choose start or pause.');
              job.goal.pause('operator_paused', 'The operator paused automatic continuation.');
              return reply(200, job.goal.status());
            }
          }
          if (runRoute[2] === '/fresh') {
            if (method === 'GET') return reply(200, freshDraft(run));
            if (method === 'POST') {
              if (req.headers.authorization !== `Bearer ${humanKey}`) throw problem(403, 'Local operator credential required');
              const data = await body(req);
              const existing = store.replacementOf(run.id);
              if (existing) return reply(200, existing);
              const draft = freshDraft(store.run(run.id));
              if (data.confirmation !== draft.confirmation) throw problem(409, 'Review the current /fresh configuration before confirming.');
              const paths = files => files.map(f => f.path);
              return reply(202, await launch(run.task_id, { ...draft, interactive: true,
                skills: paths(draft.capabilities.skills), extensions: paths(draft.capabilities.extensions),
                mcp: paths(draft.capabilities.mcp) }, null, draft));
            }
          }
          if (runRoute[2] === '/capabilities') {
            if (method === 'GET') return reply(200, { capabilities: run.capabilities, changes: store.capabilityHistory(run.id) });
            if (method === 'POST') {
              if (req.headers.authorization !== `Bearer ${humanKey}`) throw problem(403, 'Local operator credential required');
              const { action, kind, path: selectedPath } = await body(req);
              return reply(200, await updateCapabilities(store, run.id, job, action, kind, selectedPath));
            }
          }
          if (method === 'GET' && !runRoute[2]) {
            const changes = store.capabilityHistory(run.id);
            return reply(200, { ...run, ...runSignals(store, run, job), ...(changes.length ? { capabilityChanges: changes } : {}), runtimeObservation: job?.observation });
          }
          if (method === 'GET' && runRoute[2] === '/live') {
            const after = pageNumber(requestUrl.searchParams.get('after'), 0, 0, Number.MAX_SAFE_INTEGER);
            const task = store.task(run.task_id);
            return reply(200, { run, peerWake: peerStatus(store, run, job), project: store.project(task.project_id).name, task: task.title,
              available: Boolean(job), active: Boolean(job?.active), policy: job ? job.interactive ? 'interactive' : 'background' : null,
              phase: job?.phase ?? null, queued: job?.queued ?? 0, resources: resources(),
              ...(job?.live.read(after) ?? { events: [], nextCursor: 0, truncated: false }) });
          }
          if (method === 'POST' && runRoute[2] === '/input') {
            const data = await body(req);
            const message = text(data.message, 'message', 6000);
            if (!job?.active || job.cancelled) throw problem(409, 'Run is no longer accepting input. No new Run was created.');
            if (!job.ready) throw problem(409, 'Run is still starting; wait for runtime readiness.');
            if (job.capChanging || job.capUnconfirmed) throw problem(409, 'Capability change pending or unconfirmed; inspect this Run');
            if (job.inputPending || (job.queued ?? 0) >= 16) throw problem(409, 'Run input is busy or its queue is full; wait before sending more.');
            if (data.requireIdle === true && (!job.interactive || job.phase !== 'waiting for input' || job.awaitingStart || job.queued))
              throw problem(409, 'Wait for an idle interactive Run to request plan options.');
            job.goal?.pause('new_input', 'New Run input took precedence.');
            job.inputPending = true;
            if (job.interactive && job.phase === 'waiting for input') job.awaitingStart = true;
            job.live.add('input', { text: message });
            try {
              // Pi chooses idle prompt vs streaming steering at its own execution boundary.
              // This is an ordinary local client input, never a Human Decision.
              const ack = await job.worker.request('prompt', data.requireIdle === true ? { message } : { message, streamingBehavior: 'steer' });
              if (ack?.disposition === 'handled') job.awaitingStart = false;
              if (!tokens.has(req.headers.authorization?.replace(/^Bearer /, ''))) job.turns?.clientAccepted();
              job.live.add('notice', { text: 'Input accepted by Pi; acceptance does not establish processing.' });
              return reply(202, { accepted: true, processed: false, runId: run.id });
            } catch {
              job.live.add('error', { text: 'Input delivery is unconfirmed. Inspect live activity before resending.' });
              throw problem(502, 'Input delivery is unconfirmed; inspect live activity before resending.');
            } finally { job.inputPending = false; job.turns?.schedule(); }
          }
          if (method === 'POST' && runRoute[2] === '/recover') {
            const data = await body(req);
            if (data.confirmReusable !== true) throw problem(400, 'Confirm that you independently checked the old worker is gone and the workspace is reusable; the Run outcome and external effects remain unknown');
            if (job?.active) throw problem(409, 'The service still owns this worker; use run stop');
            const recovered = store.recoverWorkspace(run.id, text(data.note, 'recovery note', 3000));
            return reply(200, { ...recovered, ...runSignals(store, recovered, job) });
          }
          if (method === 'POST' && runRoute[2] === '/stop') {
            await stopJob(job, 'client_stop');
            const stopped = store.run(run.id);
            return reply(200, { ...stopped, ...runSignals(store, stopped, job) });
          }
        }
        if (method === 'POST' && path === '/shutdown') {
          reply(200, { shuttingDown: true }); setImmediate(() => close()); return;
        }
        throw problem(404, 'Route not found');
      } catch (error) { if (!res.destroyed && !res.writableEnded) reply(error.status ?? 500, { error: error.status ? error.message : 'Technical failure; check request paths and local service configuration' }); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    // A rejected port bind must not perform restart recovery on an existing database.
    // This synchronous initialization finishes before HTTP requests can be handled.
    store = openStore(join(home, 'project.sqlite'));
    url = `http://127.0.0.1:${server.address().port}`;
    writeFileSync(infoPath, JSON.stringify({ url, pid: process.pid, home, agentDir }) + '\n');
  } catch (error) {
    server?.close(); store?.close(); unlinkSync(lockPath);
    if (error.code === 'EADDRINUSE') throw new Error(`Port ${port} is already in use at 127.0.0.1. Inspect the listener and its service home before stopping it. Missing runtime markers do not prove the old service exited. Project database was not opened.`);
    throw error;
  }
  function close() {
    return closing ??= (async () => {
      shuttingDown = true;
      await Promise.all([...jobs.values()].map(job => stopJob(job, 'service_stop')));
      await new Promise(resolve => server.close(resolve));
      store.close();
      unlinkSync(infoPath); unlinkSync(lockPath);
    })();
  }
  return { url, home, agentDir, serviceVersion, close };
}
