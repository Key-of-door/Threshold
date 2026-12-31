import { createHash, randomUUID } from 'node:crypto';

function invalid(message) { throw Object.assign(new Error(message), { status: 400 }); }

// Older services can ignore every query parameter and return HTTP 200 with
// the full Project. Validate before serializing the result for Pi or scripts.
export function checkBoardResponse(query, value) {
  const ids = new Set(query.getAll('taskIds').flatMap(s => s.split(',')));
  const since = query.has('since');
  if (!ids.size && !since && query.get('view') !== 'compact') return;
  const valid = value?.view === 'compact' && typeof value.cursor === 'string' && value.cursor &&
    Array.isArray(value.tasks) && Array.isArray(value.otherUnsettledRuns) &&
    (since ? value.reset === true || value.delta === true : value.delta === false) &&
    (!ids.size || (value.tasks.every(t => ids.has(t.id)) && (value.delta || value.tasks.length === ids.size)));
  if (!valid) throw new Error(JSON.stringify({ code: 'COMPACT_BOARD_UNAVAILABLE', retryable: false,
    message: 'The service did not honor the compact Board contract. Response withheld. Keep the last good cursor.',
    next: 'Use taskId alone for one Task. Ask the operator to check threshold service status and the running build.' }));
}

// One connection owns writes. TEMP triggers share their transaction (including
// rollbacks). Keep one generation per touched task, never an operation history.
export function boardReader(db, unsettled) {
  const epoch = randomUUID();
  db.exec(`
    CREATE TEMP TABLE board_clock (tick INTEGER NOT NULL);
    INSERT INTO board_clock VALUES (0);
    CREATE TEMP TABLE board_changes (task_id TEXT PRIMARY KEY, tick INTEGER NOT NULL);
  `);
  for (const [table, key, ops] of [
    ['tasks', 'NEW.id', ['INSERT', 'UPDATE']],
    ['runs', 'NEW.task_id', ['INSERT', 'UPDATE']],
    ['checkpoints', 'NEW.task_id', ['INSERT']],
    ['messages', 'NEW.task_id', ['INSERT']],
    ['peer_deliveries', '(SELECT task_id FROM messages WHERE id=NEW.message_id)', ['UPDATE']],
    ['task_revisions', 'NEW.task_id', ['INSERT']],
    ['task_plans', 'NEW.task_id', ['INSERT', 'UPDATE']],
  ]) for (const op of ops) db.exec(`
    CREATE TEMP TRIGGER board_${table}_${op} AFTER ${op} ON main.${table} BEGIN
      UPDATE board_clock SET tick=tick+1;
      INSERT INTO board_changes VALUES (${key}, (SELECT tick FROM board_clock))
        ON CONFLICT(task_id) DO UPDATE SET tick=excluded.tick;
    END;
  `);

  const columns = 'r.id,r.task_id,r.status,r.started_at,r.ended_at,r.workspace_path,r.started_by_run_id';
  const occupied = db.prepare(`SELECT ${columns} FROM runs r
    WHERE r.task_id IN (SELECT id FROM tasks WHERE project_id=?) AND ${unsettled} ORDER BY r.rowid DESC`);
  const select = db.prepare(`SELECT t.id,t.title,t.status,
    coalesce((SELECT max(revision) FROM task_revisions WHERE task_id=t.id),1) revision,
    (SELECT id FROM checkpoints WHERE task_id=t.id ORDER BY rowid DESC LIMIT 1) checkpointId,
    (SELECT count(*) FROM messages WHERE task_id=t.id) count,
    (SELECT coalesce(max(id),0) FROM messages WHERE task_id=t.id) latestId,
    (SELECT status FROM task_plans WHERE task_id=t.id AND status IN ('active','needs_review')) planStatus,
    (SELECT id FROM task_plans WHERE task_id=t.id AND status='proposed') pendingPlanId,
    (SELECT id FROM runs WHERE task_id=t.id ORDER BY rowid DESC LIMIT 1) latestIdRun
    FROM tasks t LEFT JOIN board_changes b ON b.task_id=t.id
    WHERE t.project_id=? AND (? IS NULL OR t.id IN (SELECT value FROM json_each(?)))
    AND coalesce(b.tick,0)>? ORDER BY t.rowid DESC`);
  const latest = db.prepare(`SELECT ${columns},r.exit_code, r.workspace_recovery_json IS NOT NULL AS workspaceReleased, r.error IS NOT NULL AS hasError FROM runs r WHERE id=?`);
  const selectedCount = db.prepare('SELECT count(*) n FROM tasks WHERE project_id=? AND id IN (SELECT value FROM json_each(?))');
  const total = db.prepare('SELECT count(*) n FROM tasks WHERE project_id=?');
  const clock = db.prepare('SELECT tick FROM board_clock');

  return (project, query, full) => {
    const ids = query.getAll('taskIds').flatMap(x => x.split(','));
    const since = query.get('since');
    const view = query.get('view') ?? (ids.length || since !== null ? 'compact' : 'full');
    if (view === 'full' && !ids.length && since === null) return full();
    if (view !== 'compact') invalid('Use view=compact for taskIds or since.');
    if (ids.length > 200 || ids.some(id => !id || id.length > 36)) invalid('Use 1 to 200 full Task IDs.');
    const selection = [...new Set(ids)].sort();
    const filter = selection.length ? JSON.stringify(selection) : null;
    if (filter && selectedCount.get(project.id,filter).n !== selection.length)
      invalid('Every selected Task must belong to this Project.');
    const scope = createHash('sha256').update(JSON.stringify([epoch, project.id, filter])).digest('hex').slice(0,24);
    const { tick } = clock.get();
    const cursor = scope + '.' + tick;
    if (since !== null && !/^[a-f0-9]{24}\.\d{1,16}$/.test(since)) invalid('Invalid Board cursor.');
    const [key, offset] = since?.split('.') ?? [];
    const delta = key === scope && Number(offset) <= tick;
    const byTask = new Map();
    for (const run of occupied.all(project.id)) {
      if (!byTask.has(run.task_id)) byTask.set(run.task_id, []);
      byTask.get(run.task_id).push(run);
    }
    const tasks = select.all(project.id, filter, filter, delta ? Number(offset) : -1)
      .map(({ count, latestId, latestIdRun, ...task }) => {
        const unsettledRuns = byTask.get(task.id) ?? [];
        byTask.delete(task.id);
        const latestRun = latestIdRun ? latest.get(latestIdRun) : null;
        if (latestRun) {
          latestRun.hasError = Boolean(latestRun.hasError);
          latestRun.workspaceReleased = Boolean(latestRun.workspaceReleased);
        }
        return { ...task, latestRun, unsettledRuns, messageInbox: { count, latestId } };
      });
    const totalTasks = total.get(project.id).n;
    return { project, view, cursor, delta, reset: since !== null && !delta, totalTasks,
      omittedTasks: totalTasks - tasks.length, tasks, otherUnsettledRuns: [...byTask.values()].flat() };
  };
}
