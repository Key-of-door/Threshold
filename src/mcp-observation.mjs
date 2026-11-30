// Observe transport facts, not Pi's private connection state. "initialized" and
// "tools_discovered" are timestamped observations, never a health guarantee.
export function observeMcpTransport(transport, emit, shuttingDown = () => false, released = () => {}) {
  const pending = new Map(), tools = new Set();
  let failed = false;
  const error = () => { failed = true; emit('connection_error', tools.size); };
  transport.onMessage(message => {
    if (message.method !== undefined || message.id == null) return;
    // Pi sends integer IDs; some MCP servers echo them as decimal strings.
    const id = String(message.id);
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (message.error) { error(); return; }
    if (request.method === 'initialize' && message.result?.protocolVersion) emit('initialized', 0);
    if (request.method === 'tools/list' && Array.isArray(message.result?.tools)) {
      if (!request.cursor) tools.clear();
      for (const tool of message.result.tools) tools.add(tool.name);
      emit('tools_discovered', tools.size);
    }
  });
  transport.onError(error);
  transport.onClose(() => { pending.clear(); released(); emit(shuttingDown() ? 'closed' : failed ? 'connection_error' : 'disconnected', tools.size); });
  const start = transport.start.bind(transport), send = transport.send.bind(transport), close = transport.close.bind(transport);
  // Retain transport identity (Pi uses instanceof for stdio diagnostics).
  return Object.assign(transport, {
    async start() { emit('connecting', 0); try { await start(); } catch (e) { error(); throw e; } },
    async send(message) {
      const tracked = ['initialize', 'tools/list'].includes(message.method) && message.id != null;
      if (tracked) pending.set(String(message.id), { method: message.method, cursor: message.params?.cursor });
      try { await send(message); } catch (e) { if (tracked) pending.delete(String(message.id)); error(); throw e; }
    },
    async close() { await close(); released(); if (shuttingDown()) emit('closed', tools.size); },
  });
}
