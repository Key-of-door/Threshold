import { createMcpExtension } from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { loadMcpSelection } from './mcp-config.mjs';
import { observeMcpTransport } from './mcp-observation.mjs';
import { installLiveCapabilities } from './live-capabilities.ts';

export default async function (pi: ExtensionAPI) {
  const files = JSON.parse(process.env.THRESHOLD_MCP_SELECTION ?? '[]');
  const selected = loadMcpSelection(files);
  const dynamic = Boolean(process.env.THRESHOLD_LIVE_CAPABILITIES && process.send);
  const states = new Map<string, string>();
  const openTransports = new Map<object, string>();
  const initialTools = new Set<string>();
  if (dynamic) for (const entry of selected.servers) pi.registerMcpServer(entry.name, entry.config);
  // Reuse Pi's transport, auth, retry and shutdown behavior. Like its validator,
  // this factory is a pinned internal import covered by real-process tests.
  const { createDefaultTransport } = await import(new URL('./extensions/mcp/runtime.js', import.meta.resolve('@earendil-works/pi-coding-agent')).href);
  let shuttingDown = false;
  let ui;
  const emit = (name: string, state: string, toolCount = 0) => {
    states.set(name, state);
    // A bounded observation event, outside model context and durable history.
    // No endpoint, headers, arguments, results or server error text leave here.
    ui?.setStatus('threshold:mcp', JSON.stringify({ name, state, toolCount }));
  };
  pi.on('session_start', (_event, ctx) => {
    ui = ctx.ui;
    if (dynamic) for (const tool of pi.getActiveTools()) initialTools.add(tool);
    for (const entry of selected.servers) emit(entry.name, entry.config.enabled === false ? 'disabled' : 'selected');
  });
  pi.on('session_shutdown', () => { shuttingDown = true; });
  await createMcpExtension({
    loadConfig: () => dynamic ? { servers: [], errors: [], autoEnableCodemode: false } : selected,
    // RPC cannot open Pi's interactive manager. Never let a selected file become
    // a shared mutable configuration through an upstream command/UI change.
    updateConfig: () => { throw new Error('MCP selection belongs to this Run; edit the file and start a fresh Run'); },
    createTransport: (entry, cwd, auth) => {
      try {
        const transport = createDefaultTransport(entry, cwd, auth);
        if (dynamic) openTransports.set(transport, entry.name);
        return observeMcpTransport(transport, (state, count) => emit(entry.name, state, count),
          () => shuttingDown, () => openTransports.delete(transport));
      } catch (error) { emit(entry.name, 'connection_error'); throw error; }
    },
  })(pi);
  if (dynamic) installLiveCapabilities(pi, files, states, initialTools, name => [...openTransports.values()].includes(name));
}
