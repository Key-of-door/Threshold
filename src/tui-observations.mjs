// Read models for the native TUI. Never infer a launch from an inbox message.
export const active = run => ['starting', 'running'].includes(run?.status);
export const held = run => active(run) || run?.status === 'unknown' && !run.workspace_recovery && !run.workspaceReleased;
export const failed = run => Boolean(run?.error || run?.hasError || run?.exit_code);
export const taskRuns = task => [...new Map([...(task.unsettledRuns ?? []), task.latestRun].filter(Boolean)
  .map(run => [run.id, run])).values()];

export async function compactBoard(call, id, previous) {
  const base = previous?.project.id === id && previous.cursor ? previous : null;
  const path = `/projects/${id}/board?view=compact`;
  const next = await call(path + (base ? '&since=' + encodeURIComponent(base.cursor) : ''));
  if (!next.delta) return next;
  if (!base) throw new Error('Missing initial Board snapshot.');
  const changed = new Map(next.tasks.map(t => [t.id, t]));
  const existing = new Set(base.tasks.map(t => t.id));
  const tasks = [...next.tasks.filter(t => !existing.has(t.id)), ...base.tasks.map(t => changed.get(t.id) ?? t)];
  // An unchanged Task still owns its occupied worktrees. A service restart
  // returns a reset snapshot. Never merge deltas into an incomplete base.
  if (tasks.length !== next.totalTasks) return call(path);
  return { ...next, tasks };
}

export async function withPhases(call, board) {
  const ids = [...new Set(board.tasks.flatMap(t => t.unsettledRuns ?? []).filter(active).map(r => r.id))];
  const interactions = {};
  // Do not open a connection per worker all at once on a large Board.
  for (let i = 0; i < ids.length; i += 6) await Promise.all(ids.slice(i, i+6).map(async id => {
    try {
      const live = await call(`/runs/${id}/live?after=${Number.MAX_SAFE_INTEGER}`);
      interactions[id] = live.active ? live.phase : 'no active live observation';
    } catch { interactions[id] = 'live observation unavailable'; }
  }));
  return { ...board, interactions };
}

// Compatibility with an already running alpha.12 service. This is explicitly
// a partial view. Include older senders only after verifying their parent.
export async function observedChildren(call, run, context, board) {
  const last = context.messageInbox?.latestId ?? 0;
  const inbox = last ? (await call(`/tasks/${run.task_id}/messages?after=${Math.max(0, last - 20)}&limit=20`)).messages : [];
  const directed = new Map(inbox.filter(m => m.target_run_id === run.id).map(m => [m.from_run_id, m]));
  const tasks = new Map(board.tasks.map(t => [t.id, t]));
  const children = new Map();
  function add(r, task) {
    if (r.started_by_run_id !== run.id || !task) return;
    const msg = directed.get(r.id);
    const cp = [context.checkpoint, task.checkpoint].find(c => c?.run_id === r.id);
    children.set(r.id, { ...r, task_id: task.id, title: task.title, assessment: task.status,
      messageId: msg?.id, messageTime: msg?.created_at, delivery: msg?.delivery_state, messageText: msg?.body?.slice(0, 180),
      checkpointId: cp?.id ?? r.executionEvidence?.lastCheckpointId,
      checkpointTime: cp?.created_at, checkpointText: cp?.summary?.slice(0, 180) });
  }
  for (const task of tasks.values()) for (const r of taskRuns(task)) add(r, task);
  for (const r of context.recentRuns ?? []) add(r, tasks.get(run.task_id));
  const senders = [...directed.keys()].reverse().filter(id => !children.has(id)).slice(0, 6);
  await Promise.all(senders.map(async id => {
    const r = await call('/runs/' + id);
    add(r, tasks.get(r.task_id));
  }));
  const rows = [...children.values()].sort((a, b) => b.started_at.localeCompare(a.started_at));
  const needs = rows.filter(r => !r.checkpointTime && tasks.get(r.task_id).checkpointId);
  await Promise.all([...new Set(needs.map(r => r.task_id))].slice(0,6).map(async id => {
    const { checkpoints } = await call(`/tasks/${id}/checkpoints?limit=20`);
    for (const r of needs.filter(c => c.task_id === id)) {
      const cp = checkpoints.find(c => c.run_id === r.id);
      if (cp) Object.assign(r, { checkpointId: cp.id, checkpointTime: cp.created_at, checkpointText: cp.preview });
    }
  }));
  return { runId: run.id, partial: true, children: rows, total: rows.length };
}

export function groupsFor(task, phases) {
  const runs = taskRuns(task);
  const attention = task.pendingPlanId || task.planStatus === 'needs_review' || task.plan?.status === 'needs_review' ||
    runs.some(r => failed(r) || r.status === 'unknown' && held(r) || phases?.[r.id] === 'waiting for input');
  const working = runs.some(r => active(r) && phases?.[r.id] !== 'waiting for input');
  return [attention && 'Attention', working && 'Working', task.status === 'done' && 'Done', 'Other'].filter(Boolean);
}

// Exact and substring hits precede ordered, non-contiguous matches.
export function matchRank(query, ...values) {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  let best = Infinity;
  for (const value of values.filter(Boolean)) {
    const s = value.toLowerCase();
    if (s === q) return 0;
    if (s.includes(q)) best = Math.min(best, s.startsWith(q) ? 1 : 2);
    else {
      let i = -1;
      for (const ch of q) { i = s.indexOf(ch, i + 1); if (i < 0) break; }
      if (i >= 0) best = Math.min(best, 3);
    }
  }
  return best;
}

export function toolGroups(events) {
  const out = [];
  for (let i = 0; i < events.length;) {
    const start = i;
    while (events[i]?.type === 'tool_start' && events[i+1]?.type === 'tool_end' &&
      events[i].name === events[i+1].name && !events[i+1].failed) i += 2;
    if (i - start >= 4) out.push({ type: 'group', cursor: events[start].cursor, events: events.slice(start, i) });
    else if (i !== start) out.push(...events.slice(start, i));
    else out.push(events[i++]);
  }
  return out;
}
