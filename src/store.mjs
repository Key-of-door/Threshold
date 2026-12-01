import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { taskPlans } from './task-plans.mjs';
const now = () => new Date().toISOString();
const unsettled = "(status IN ('starting','running') OR (status='unknown' AND workspace_recovery_json IS NULL))";

export function openStore(path) {
  const db = new DatabaseSync(path);
  try {
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > 13) throw new Error('Database is newer than this service');
  if (version === 0) db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, repo_path TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, instructions TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'in_progress');
    CREATE TABLE runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), provider TEXT NOT NULL, model TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, exit_code INTEGER, error TEXT);
    CREATE TABLE checkpoints (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), run_id TEXT REFERENCES runs(id), summary TEXT NOT NULL, git_json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX checkpoints_task ON checkpoints(task_id, created_at);
    CREATE TABLE decisions (task_id TEXT NOT NULL REFERENCES tasks(id), target TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('allow','deny')), updated_at TEXT NOT NULL, PRIMARY KEY(task_id,target));
    CREATE TABLE fake_deployments (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), target TEXT NOT NULL, created_at TEXT NOT NULL);
    PRAGMA user_version=1; COMMIT;`);
  if (version < 2) db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE runs ADD COLUMN objective TEXT;
    ALTER TABLE tasks ADD COLUMN status_update_json TEXT;
    PRAGMA user_version=2; COMMIT;`);
  if (version < 3) db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id), from_run_id TEXT REFERENCES runs(id), body TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX messages_task ON messages(task_id,id);
    PRAGMA user_version=3; COMMIT;`);
  if (version < 4) db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE runs ADD COLUMN capabilities_json TEXT;
    PRAGMA user_version=4; COMMIT;`);
  if (version < 5) db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE runs ADD COLUMN workspace_path TEXT;
    ALTER TABLE runs ADD COLUMN started_by_run_id TEXT REFERENCES runs(id);
    UPDATE runs SET workspace_path=(SELECT p.repo_path FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=runs.task_id);
    PRAGMA user_version=5; COMMIT;`);
  if (version < 6) db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE runs ADD COLUMN workspace_recovery_json TEXT;
    PRAGMA user_version=6; COMMIT;`);
  if (version < 7) db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE projects ADD COLUMN archived_at TEXT;
    PRAGMA user_version=7; COMMIT;`);
  if (version < 8) db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE runs ADD COLUMN model_settings_json TEXT;
    PRAGMA user_version=8; COMMIT;`);
  if (version < 9) db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE runs ADD COLUMN execution_json TEXT;
    PRAGMA user_version=9; COMMIT;`);
  if (version < 10) db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE peer_deliveries (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id),
      target_run_id TEXT NOT NULL REFERENCES runs(id),
      reply_to_message_id INTEGER REFERENCES messages(id),
      delivery_state TEXT NOT NULL CHECK (delivery_state IN ('pending','unconfirmed','accepted'))
    );
    CREATE INDEX peer_pending ON peer_deliveries(target_run_id,delivery_state,message_id);
    PRAGMA user_version=10; COMMIT;`);
  if (version < 11) db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE capability_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id),
      action TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL,
      finished_at TEXT, selection_json TEXT);
    CREATE INDEX capability_changes_run ON capability_changes(run_id,status,id);
    PRAGMA user_version=11; COMMIT;`);
  if (version < 12) db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE task_revisions (task_id TEXT NOT NULL REFERENCES tasks(id), revision INTEGER NOT NULL,
      previous_instructions TEXT NOT NULL, instructions TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(task_id,revision));
    ALTER TABLE runs ADD COLUMN fresh_from_run_id TEXT REFERENCES runs(id);
    CREATE UNIQUE INDEX runs_fresh_from ON runs(fresh_from_run_id) WHERE fresh_from_run_id IS NOT NULL;
    PRAGMA user_version=12; COMMIT;`);
  if (version < 13) db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE task_plans (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), task_revision INTEGER NOT NULL,
      run_id TEXT NOT NULL REFERENCES runs(id), status TEXT NOT NULL CHECK(status IN ('proposed','active','needs_review','superseded')),
      options_json TEXT NOT NULL, choice INTEGER, note TEXT, created_at TEXT NOT NULL, selected_at TEXT);
    CREATE UNIQUE INDEX plan_pending ON task_plans(task_id) WHERE status='proposed';
    CREATE UNIQUE INDEX plan_current ON task_plans(task_id) WHERE status IN ('active','needs_review');
    PRAGMA user_version=13; COMMIT;`);
  const effectiveCaps = db.prepare("SELECT selection_json FROM capability_changes WHERE run_id=? AND status='applied' ORDER BY id DESC LIMIT 1");
  const messageRows = 'SELECT m.*, d.target_run_id, d.reply_to_message_id, d.delivery_state FROM messages m LEFT JOIN peer_deliveries d ON d.message_id=m.id';
  const readRun = row => row ? { ...row,
    execution: row.execution_json ? JSON.parse(row.execution_json) : null, execution_json: undefined,
    modelSettings: row.model_settings_json ? JSON.parse(row.model_settings_json) : null, model_settings_json: undefined,
    capabilities: JSON.parse(effectiveCaps.get(row.id)?.selection_json ?? row.capabilities_json ?? 'null'), capabilities_json: undefined,
    workspace_recovery: row.workspace_recovery_json ? JSON.parse(row.workspace_recovery_json) : null, workspace_recovery_json: undefined } : undefined;
  db.prepare(`UPDATE runs SET status='unknown', error='Service restarted without a process exit observation',
    execution_json=CASE WHEN json_extract(execution_json,'$.goal.status') IN ('active','waiting_for_peer')
      THEN json_set(execution_json,'$.goal.status','paused','$.goal.reason','service_restarted','$.goal.note','Worker exit is unknown.')
      ELSE execution_json END WHERE status IN ('starting','running')`).run();
  const requiredTask = id => {
    const task = db.prepare(`SELECT t.*, COALESCE((SELECT MAX(revision) FROM task_revisions WHERE task_id=t.id),1) AS revision
      FROM tasks t WHERE t.id=?`).get(id);
    if (!task) throw Object.assign(new Error('Task not found'), { status: 404 });
    return { ...task, status_update: task.status_update_json ? JSON.parse(task.status_update_json) : null, status_update_json: undefined };
  };
  const requiredProject = id => {
    const project = db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!project) throw Object.assign(new Error('Project not found'), { status: 404 });
    return project;
  };
  const activeProject = id => {
    const project = requiredProject(id);
    if (project.archived_at) throw Object.assign(new Error(`Project is archived. Restore it with threshold project restore ${id} before creating Tasks or Runs.`), { status: 409 });
    return project;
  };
  const plans = taskPlans(db, id => {
    const task = requiredTask(id);
    activeProject(task.project_id);
    return task;
  });
  return {
    db,
    plans,
    beginCapabilityChange(runId, action, kind, path) {
      return Number(db.prepare("INSERT INTO capability_changes(run_id,action,kind,path,status,requested_at) VALUES (?,?,?,?,'unconfirmed',?)").run(runId,action,kind,path,now()).lastInsertRowid);
    },
    finishCapabilityChange(id, status, selection) {
      db.prepare('UPDATE capability_changes SET status=?, finished_at=?, selection_json=? WHERE id=?').run(status,now(),selection ? JSON.stringify(selection) : null,id);
    },
    capabilityHistory(runId) {
      return db.prepare('SELECT id,action,kind,path,status,requested_at,finished_at FROM capability_changes WHERE run_id=? ORDER BY id').all(runId);
    },
    createProject(name, repoPath) {
      const existing = db.prepare('SELECT * FROM projects WHERE repo_path=?').get(repoPath);
      if (existing) return existing;
      const project = { id: randomUUID(), name, repo_path: repoPath, created_at: now(), archived_at: null };
      db.prepare('INSERT INTO projects(id,name,repo_path,created_at) VALUES (?,?,?,?)').run(project.id, name, repoPath, project.created_at);
      return project;
    },
    archiveProject(id) {
      const project = requiredProject(id);
      if (project.archived_at) return project;
      const occupied = db.prepare(`SELECT r.id FROM runs r JOIN tasks t ON t.id=r.task_id WHERE t.project_id=?
        AND (r.status IN ('starting','running') OR (r.status='unknown' AND r.workspace_recovery_json IS NULL)) LIMIT 1`).get(id);
      if (occupied) throw Object.assign(new Error(`Project has an active or unresolved Run (${occupied.id}). Inspect it and stop active work or resolve its existing workspace occupancy before archiving. No worker was stopped.`), { status: 409 });
      db.prepare('UPDATE projects SET archived_at=? WHERE id=?').run(now(), id);
      return requiredProject(id);
    },
    restoreProject(id) {
      requiredProject(id);
      db.prepare('UPDATE projects SET archived_at=NULL WHERE id=?').run(id);
      return requiredProject(id);
    },
    createTask(projectId, title, instructions) {
      activeProject(projectId);
      const task = { id: randomUUID(), project_id: projectId, title, instructions, status: 'in_progress' };
      db.prepare('INSERT INTO tasks(id,project_id,title,instructions,status) VALUES (?,?,?,?,?)').run(task.id, projectId, title, instructions, task.status);
      return requiredTask(task.id);
    },
    task: requiredTask,
    reviseTask(id, expected, instructions) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const task = requiredTask(id);
        activeProject(task.project_id);
        if (task.revision !== expected) throw Object.assign(new Error(`Task is now v${task.revision}. Reopen /task and review the current instructions before saving.`), { status: 409 });
        if (task.instructions !== instructions) {
          db.prepare("INSERT INTO task_revisions VALUES (?,?,?,?,'operator',?)").run(id, expected + 1, task.instructions, instructions, now());
          db.prepare('UPDATE tasks SET instructions=? WHERE id=?').run(instructions, id);
          db.prepare("UPDATE task_plans SET status='needs_review' WHERE task_id=? AND status='active'").run(id);
          db.prepare("UPDATE task_plans SET status='superseded' WHERE task_id=? AND status='proposed'").run(id);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return requiredTask(id);
    },
    taskRevisions(id, after, limit) {
      requiredTask(id);
      return db.prepare('SELECT * FROM task_revisions WHERE task_id=? AND revision>? ORDER BY revision LIMIT ?').all(id, after, limit);
    },
    project: id => db.prepare('SELECT * FROM projects WHERE id=?').get(id),
    projects: () => db.prepare('SELECT * FROM projects ORDER BY created_at').all(),
    lookup(kind, prefix, projectId) {
      const queries = {
        project: ['SELECT id, name AS label FROM projects WHERE substr(id,1,?)=? ORDER BY id LIMIT 21', [prefix.length, prefix]],
        task: ['SELECT id, title AS label FROM tasks WHERE substr(id,1,?)=? AND (? IS NULL OR project_id=?) ORDER BY id LIMIT 21', [prefix.length, prefix, projectId ?? null, projectId ?? null]],
        run: ['SELECT r.id, r.objective AS label FROM runs r JOIN tasks t ON t.id=r.task_id WHERE substr(r.id,1,?)=? AND (? IS NULL OR t.project_id=?) ORDER BY r.id LIMIT 21', [prefix.length, prefix, projectId ?? null, projectId ?? null]],
      };
      const [sql, params] = queries[kind];
      const rows = db.prepare(sql).all(...params);
      return { matches: rows.slice(0, 20), hasMore: rows.length > 20 };
    },
    tasks: () => db.prepare('SELECT id FROM tasks').all().map(row => requiredTask(row.id)),
    // Compact index for the bare `status` CLI: no instructions, checkpoints or Run objectives.
    statusIndex(includeArchived = false) {
      return {
        unresolvedRuns: db.prepare("SELECT id,task_id,workspace_path FROM runs WHERE status='unknown' AND workspace_recovery_json IS NULL ORDER BY started_at").all(),
        projects: db.prepare('SELECT id, name, repo_path, archived_at FROM projects WHERE (? OR archived_at IS NULL) ORDER BY created_at').all(Number(includeArchived)),
        tasks: db.prepare(`SELECT t.id,t.project_id,t.title,t.status,t.status_update_json FROM tasks t JOIN projects p ON p.id=t.project_id
          WHERE (? OR p.archived_at IS NULL) ORDER BY t.rowid`).all(Number(includeArchived))
          .map(row => ({ id: row.id, project_id: row.project_id, title: row.title, status: row.status,
            status_update: row.status_update_json ? JSON.parse(row.status_update_json) : null })),
      };
    },
    updateTaskStatus(taskId, status, note, runId = null) {
      requiredTask(taskId);
      const update = { source: runId ? 'agent' : 'client', runId, note, updatedAt: now() };
      db.prepare('UPDATE tasks SET status=?,status_update_json=? WHERE id=?').run(status, JSON.stringify(update), taskId);
      return requiredTask(taskId);
    },
    context(id) {
      const task = requiredTask(id);
      const checkpoint = db.prepare('SELECT * FROM checkpoints WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(id);
      return { task, plan: plans.current(id), pendingPlanId: plans.pendingId(id), project: this.project(task.project_id),
        checkpoint: checkpoint ? { ...checkpoint, source: 'agent_summary', git: JSON.parse(checkpoint.git_json), git_json: undefined } : null,
        recentRuns: db.prepare('SELECT * FROM runs WHERE task_id=? ORDER BY rowid DESC LIMIT 5').all(id).map(readRun),
        messageInbox: { scope: 'task', ...db.prepare('SELECT COUNT(*) AS count, COALESCE(MAX(id),0) AS latestId FROM messages WHERE task_id=?').get(id) } };
    },
    sendMessage(taskId, body, runId = null, targetRunId = null, replyTo = null) {
      const task = requiredTask(taskId);
      if (runId) {
        const run = this.run(runId);
        if (!run || requiredTask(run.task_id).project_id !== task.project_id)
          throw Object.assign(new Error('Sender Run must belong to the target Task Project'), { status: 403 });
      }
      if (targetRunId !== null) {
        if (!runId || targetRunId === runId || typeof targetRunId !== 'string' || this.run(targetRunId)?.task_id !== taskId)
          throw Object.assign(new Error('A peer message needs a sender and a different recipient Run in the addressed Task'), { status: 400 });
      }
      if (replyTo !== null && (!targetRunId || !Number.isSafeInteger(replyTo) || !db.prepare(
        'SELECT 1 FROM messages m JOIN tasks t ON t.id=m.task_id WHERE m.id=? AND t.project_id=?').get(replyTo, task.project_id)))
        throw Object.assign(new Error('Reply must reference an existing message in this Project and have a recipient Run'), { status: 400 });
      db.exec('BEGIN IMMEDIATE');
      try {
        const { lastInsertRowid } = db.prepare('INSERT INTO messages(task_id,from_run_id,body,created_at) VALUES (?,?,?,?)').run(taskId, runId, body, now());
        if (targetRunId) db.prepare("INSERT INTO peer_deliveries VALUES (?,?,?,'pending')").run(lastInsertRowid, targetRunId, replyTo);
        const row = db.prepare(messageRows+' WHERE m.id=?').get(lastInsertRowid);
        db.exec('COMMIT');
        return { ...row, project_id: task.project_id, source: runId ? 'agent' : 'client' };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    claimPeerMessages(runId) {
      // One writer. Commit the uncertainty marker before crossing the Pi process boundary.
      const ids = db.prepare(`UPDATE peer_deliveries SET delivery_state='unconfirmed' WHERE message_id IN
        (SELECT message_id FROM peer_deliveries WHERE target_run_id=? AND delivery_state='pending' ORDER BY message_id LIMIT 4)
        RETURNING message_id`).all(runId).map(r => r.message_id);
      return ids.length ? db.prepare(messageRows+' WHERE m.id IN (SELECT value FROM json_each(?)) ORDER BY m.id').all(JSON.stringify(ids)) : [];
    },
    acceptPeerMessages(ids) {
      db.prepare("UPDATE peer_deliveries SET delivery_state='accepted' WHERE message_id IN (SELECT value FROM json_each(?)) AND delivery_state='unconfirmed'").run(JSON.stringify(ids));
    },
    readMessages(taskId, after = 0, limit = 10) {
      const task = requiredTask(taskId);
      const rows = db.prepare(messageRows+' WHERE m.task_id=? AND m.id>? ORDER BY m.id LIMIT ?').all(taskId, after, limit + 1);
      const messages = rows.slice(0, limit).map(row => ({ ...row, project_id: task.project_id, source: row.from_run_id ? 'agent' : 'client' }));
      return { scope: 'task', taskId, messages, nextAfter: messages.at(-1)?.id ?? after, hasMore: rows.length > limit };
    },
    checkpoint(taskId, runId, summary, git) {
      requiredTask(taskId);
      const checkpoint = { id: randomUUID(), task_id: taskId, run_id: runId, summary, git, created_at: now(), source: 'agent_summary' };
      db.prepare('INSERT INTO checkpoints VALUES (?,?,?,?,?,?)').run(checkpoint.id, taskId, runId, summary, JSON.stringify(git), checkpoint.created_at);
      return checkpoint;
    },
    startRun(taskId, provider, model, objective = null, capabilities = { skills: [], extensions: [] }, workspacePath, startedBy = null, modelSettings = {}, execution = null, freshFrom = null) {
      const task = requiredTask(taskId);
      activeProject(task.project_id);
      const id = randomUUID();
      db.prepare("INSERT INTO runs(id,task_id,provider,model,status,started_at,objective,capabilities_json,workspace_path,started_by_run_id,model_settings_json,execution_json,fresh_from_run_id) VALUES (?,?,?,?,'starting',?,?,?,?,?,?,?,?)").run(id, taskId, provider, model, now(), objective, JSON.stringify(capabilities), workspacePath ?? this.project(task.project_id).repo_path, startedBy, JSON.stringify({ requested: modelSettings, effective: null }), execution ? JSON.stringify(execution) : null, freshFrom);
      return this.run(id);
    },
    runCount: () => db.prepare('SELECT COUNT(*) AS n FROM runs').get().n,
    replacementOf: id => readRun(db.prepare('SELECT * FROM runs WHERE fresh_from_run_id=?').get(id)),
    unsettledRunCount: () => db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE ${unsettled}`).get().n,
    worktreeOccupied: path => !!db.prepare(`SELECT 1 FROM runs WHERE workspace_path=? AND ${unsettled} LIMIT 1`).get(path),
    recoverWorkspace(id, note) {
      // Client confirmation releases occupancy only. The unobserved outcome stays unknown.
      const recovery = { source: 'client', confirmedAt: now(), note };
      db.prepare("UPDATE runs SET workspace_recovery_json=? WHERE id=? AND status='unknown' AND workspace_recovery_json IS NULL")
        .run(JSON.stringify(recovery), id);
      const run = this.run(id);
      if (!run) throw Object.assign(new Error('Run not found'), { status: 404 });
      if (run.status !== 'unknown') throw Object.assign(new Error('Only an unknown Run can have its workspace recovered; use run stop for an active worker'), { status: 409 });
      return run;
    },
    board(projectId) {
      const project = this.project(projectId);
      if (!project) throw Object.assign(new Error('Project not found'), { status: 404 });
      const clip = value => value && value.slice(0, 500);
      return { project, tasks: db.prepare('SELECT id FROM tasks WHERE project_id=? ORDER BY rowid DESC').all(projectId).map(({ id }) => {
        const { task, plan, pendingPlanId, checkpoint, recentRuns, messageInbox } = this.context(id);
        const messages = db.prepare(messageRows+' WHERE m.task_id=? ORDER BY m.id DESC LIMIT 3').all(id);
        const briefRun = run => ({ id: run.id, status: run.status, objective: clip(run.objective), workspace_path: run.workspace_path,
          started_at: run.started_at, ended_at: run.ended_at, error: run.error, started_by_run_id: run.started_by_run_id,
          workspace_recovery: run.workspace_recovery, execution: run.execution });
        return { id, title: task.title, revision: task.revision, instructionsPreview: clip(task.instructions), status: task.status, status_update: task.status_update,
          plan: plan && { title: plan.title, status: plan.status, taskRevision: plan.taskRevision },
          pendingPlanId,
          unsettledRuns: db.prepare(`SELECT * FROM runs WHERE task_id=? AND ${unsettled}`).all(id).map(readRun).map(briefRun),
          latestRun: recentRuns[0] ? briefRun(recentRuns[0]) : null,
          checkpoint: checkpoint ? { id: checkpoint.id, run_id: checkpoint.run_id, source: checkpoint.source, summary: clip(checkpoint.summary), created_at: checkpoint.created_at } : null,
          messageInbox, recentMessages: messages.map(message => ({ ...message, body: clip(message.body), source: message.from_run_id ? 'agent' : 'client' })) };
      }), summariesTruncatedAt: 500 };
    },
    run: id => readRun(db.prepare('SELECT * FROM runs WHERE id=?').get(id)),
    recordModelSettings(id, effective) {
      const settings = this.run(id).modelSettings;
      db.prepare('UPDATE runs SET model_settings_json=? WHERE id=?').run(JSON.stringify({ ...settings, effective }), id);
    },
    running(id, sessionId) { db.prepare("UPDATE runs SET status='running',session_id=? WHERE id=?").run(sessionId, id); },
    saveRunGoal(id, goal) {
      db.prepare("UPDATE runs SET execution_json=json_set(execution_json,'$.goal',json(?)) WHERE id=?").run(JSON.stringify(goal), id);
    },
    endRun(id, exit, error, stopReason) {
      const execution = this.run(id).execution;
      db.prepare("UPDATE runs SET status='ended',ended_at=?,exit_code=?,error=?,execution_json=? WHERE id=?")
        .run(now(), exit.code, error ?? null, execution ? JSON.stringify({ ...execution, ...(stopReason ? { stopReason } : {}) }) : null, id);
    },
    decide(taskId, target, decision) {
      requiredTask(taskId);
      db.prepare('INSERT INTO decisions VALUES (?,?,?,?) ON CONFLICT(task_id,target) DO UPDATE SET decision=excluded.decision,updated_at=excluded.updated_at').run(taskId, target, decision, now());
      return { action: 'fake_deploy', taskId, target, decision };
    },
    controlledState(taskId) {
      requiredTask(taskId);
      return { decisions: db.prepare('SELECT * FROM decisions WHERE task_id=?').all(taskId), results: db.prepare('SELECT * FROM fake_deployments WHERE task_id=?').all(taskId) };
    },
    fakeDeploy(taskId, target) {
      requiredTask(taskId);
      const operation = { action: 'fake_deploy', taskId, target };
      // The fake effect is a DB row: check and insert share one short local transaction.
      db.exec('BEGIN IMMEDIATE');
      try {
        const decision = db.prepare('SELECT decision FROM decisions WHERE task_id=? AND target=?').get(taskId, target);
        if (!decision || decision.decision === 'deny') {
          db.exec('COMMIT');
          return { status: decision ? 'NO' : 'ASK', operation,
            block: { operation, reason: decision ? 'Human denied this operation' : 'Missing Human decision for this task and target' } };
        }
        const result = { id: randomUUID(), ...operation, effect: 'local SQLite fake deployment record', created_at: now() };
        db.prepare('INSERT INTO fake_deployments VALUES (?,?,?,?)').run(result.id, taskId, target, result.created_at);
        db.exec('COMMIT');
        return { status: 'GO', operation, result };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close: () => db.close(),
  };
  } catch (error) {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* Preserve the original initialization failure. */ }
    try { db.close(); } catch { /* Do not hide the migration error. */ }
    throw error;
  }
}
