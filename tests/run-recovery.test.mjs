import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { git } from '../src/git.mjs';
import { openStore } from '../src/store.mjs';
import { startService } from '../src/service.mjs';
import { display } from '../src/cli-display.mjs';

const exec = promisify(execFile), cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('unobserved worker exits retain the last goal count and require explicit worktree recovery', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'threshold-goal-recovery-')), 'project.sqlite');
  let store = openStore(path);
  try {
    const project = store.createProject('Recovery', '/repo'), task = store.createTask(project.id, 'Review', 'Check changes');
    const ids = ['active', 'waiting_for_peer'].map((status, i) => {
      const run = store.startRun(task.id, 'fixture', 'fixture', null, undefined, '/tree-'+i, null, {}, { mode: 'interactive' });
      store.running(run.id, 'session-'+i);
      store.saveRunGoal(run.id, { status, reason: 'goal_turn', turns: 4, note: '' });
      return run.id;
    });
    store.close(); store = openStore(path);
    for (const id of ids) {
      const run = store.run(id);
      assert.equal(run.status, 'unknown');
      assert.ok(store.worktreeOccupied(run.workspace_path));
      assert.deepEqual(run.execution.goal, { status: 'paused', reason: 'service_restarted', turns: 4, note: 'Worker exit is unknown.' });
    }
  } finally { store.close(); }
});
test('restart UNKNOWN retains occupancy until explicit client recovery, without rewriting history or stopping a new worker', async () => {
  const home = mkdtempSync(join(tmpdir(), 'threshold-recovery-'));
  git(home, 'init', join(home, 'repo'));
  const repo = realpathSync(join(home, 'repo'));
  const store = openStore(join(home, 'project.sqlite'));
  const project = store.createProject('Recovery', repo), task = store.createTask(project.id, 'Continue', 'Inspect files');
  const old = store.startRun(task.id, 'fixture', 'fixture', 'Old work', undefined, repo);
  store.running(old.id, 'old-session');
  // Persist exactly the pre-release v5 layout, exercising the additive migration on restart.
  store.db.exec('DROP TABLE task_plans; DROP TABLE task_revisions; DROP INDEX runs_fresh_from; ALTER TABLE runs DROP COLUMN fresh_from_run_id; DROP TABLE capability_changes; DROP TABLE peer_deliveries; ALTER TABLE runs DROP COLUMN execution_json; ALTER TABLE runs DROP COLUMN model_settings_json; ALTER TABLE runs DROP COLUMN workspace_recovery_json; ALTER TABLE projects DROP COLUMN archived_at; PRAGMA user_version=5;');
  store.close();
  let starts = 0, stops = 0;
  const workerFactory = () => {
    starts++;
    let finish;
    const ended = new Promise(resolve => { finish = resolve; });
    return { request: async () => ({ sessionId: 'new-session' }), turn: () => ended,
      stop: async () => { stops++; finish(); return { code: 0 }; } };
  };
  const options = { home, agentDir: home, port: 0, workerFactory };
  let service = await startService(options);
  const call = async (path, data) => {
    const r = await fetch(service.url + path, { method: data === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: r.status, body: await r.json() };
  };
  const command = args => exec(process.execPath, [cli, ...args, '--home', home, '--json'], { windowsHide: true });
  const runPath = `/runs/${old.id}`, boardPath = `/projects/${project.id}/board`;
  const launch = () => call(`/tasks/${task.id}/runs`, { provider: 'fixture', model: 'fixture' });
  try {
    const unknown = (await call(runPath)).body;
    assert.equal(unknown.status, 'unknown'); assert.equal(unknown.workspace_recovery, null);
    assert.equal(unknown.session_id, 'old-session'); assert.equal(unknown.exit_code, null); assert.equal(unknown.ended_at, null);
    assert.match(unknown.error, /without a process exit observation/);
    const index = (await call('/status')).body;
    assert.equal(index.unresolvedRuns[0].id, old.id);
    assert.match(display(index), /Unresolved Runs/);
    assert.ok(display(unknown).includes(`threshold run recover ${old.id.slice(0, 8)}`));
    assert.equal((await call(`${runPath}/stop`, {})).body.status, 'unknown');
    assert.equal(stops, 0);
    assert.equal((await launch()).status, 409);
    let board = (await call(boardPath)).body;
    assert.equal(board.resources.unsettled, 1); assert.equal(board.tasks[0].unsettledRuns.length, 1);
    assert.match(display(unknown), /Still holds this worktree/);
    assert.doesNotMatch(display(unknown), /threshold run stop/);

    const note = 'Checked old worker is gone and workspace is reusable';
    assert.equal((await call(`${runPath}/recover`, { note })).status, 400);
    assert.equal((await call(`${runPath}/recover`, { confirmReusable: true })).status, 400);
    await assert.rejects(command(['run', 'recover', old.id, '--note', note]), error => /No recovery requested/.test(error.stderr));
    await assert.rejects(command(['run', 'recover', '--confirm-reusable', '--note', note]), error => /Missing --run/.test(error.stderr));
    assert.equal((await launch()).status, 409); assert.equal(starts, 0);

    const recovered = JSON.parse((await command(['run', 'recover', old.id.slice(0, 8), '--confirm-reusable', '--note', note])).stdout);
    assert.equal(recovered.workspace_recovery.source, 'client'); assert.equal(recovered.workspace_recovery.note, note);
    assert.ok(Number.isFinite(Date.parse(recovered.workspace_recovery.confirmedAt)));
    assert.deepEqual({ ...recovered, workspace_recovery: null }, unknown);
    assert.match(display(recovered), /manually confirmed workspace reusable/);
    assert.match(display(recovered), /Old outcome remains unknown/);
    assert.match(display(recovered), /Exit code\s+Not observed/);
    board = (await call(boardPath)).body;
    assert.equal(board.resources.unsettled, 0); assert.equal(board.resources.started, 1); assert.equal(board.resources.remainingStarts, null);
    assert.equal(board.tasks[0].unsettledRuns.length, 0); assert.equal(board.tasks[0].status, 'in_progress');
    assert.deepEqual(board.tasks[0].latestRun.workspace_recovery, recovered.workspace_recovery);
    assert.match(display(board), /Workspace manually confirmed reusable; old outcome unknown/);

    await service.close(); service = await startService(options);
    assert.deepEqual((await call(runPath)).body, recovered);
    assert.equal((await call(boardPath)).body.resources.unsettled, 0);
    const next = await launch(); assert.equal(next.status, 202); assert.equal(starts, 1);
    assert.notEqual(next.body.id, old.id);
    assert.equal((await call(`/runs/${next.body.id}/recover`, { confirmReusable: true, note })).status, 409);
    assert.deepEqual((await call(`${runPath}/recover`, { confirmReusable: true, note: 'A repeated request' })).body, recovered);
    assert.equal((await call(boardPath)).body.resources.unsettled, 1); assert.equal((await launch()).status, 409);
    assert.equal(stops, 0);
    // Normal active-Run stop still observes exit and releases only its own occupancy.
    const stopped = (await call(`/runs/${next.body.id}/stop`, {})).body;
    assert.equal(stopped.status, 'ended'); assert.equal(stopped.exit_code, 0); assert.ok(stopped.ended_at);
    assert.equal(stopped.workspace_recovery, null); assert.ok(stops > 0);
    assert.equal((await call(`/runs/${next.body.id}/recover`, { confirmReusable: true, note })).status, 409);
    assert.equal((await call(boardPath)).body.resources.unsettled, 0);
    assert.deepEqual((await call(runPath)).body, recovered);
    assert.equal((await call(`/tasks/${task.id}`)).body.recentRuns.find(run => run.id === old.id).status, 'unknown');
  } finally { await service.close(); }
});

test('ambiguous recovery prefixes do not release any Run; Project scope resolves the intended Run', async () => {
  const home = mkdtempSync(join(tmpdir(), 'threshold-recovery-prefix-'));
  let store = openStore(join(home, 'project.sqlite'));
  const projects = [];
  for (let i = 1; i <= 2; i++) {
    const project = store.createProject(`Project ${i}`, `/fixture-${i}`); projects.push(project);
    const task = store.createTask(project.id, 'Task', 'Inspect');
    const run = store.startRun(task.id, 'fixture', 'fixture');
    store.db.prepare('UPDATE runs SET id=? WHERE id=?').run(`aaaaaaaa-0000-4000-8000-00000000000${i}`, run.id);
  }
  store.close();
  const service = await startService({ home, agentDir: home, port: 0 });
  const command = args => exec(process.execPath, [cli, ...args, '--home', home, '--json'], { windowsHide: true });
  try {
    await assert.rejects(command(['run', 'recover', 'aaaaaaaa', '--confirm-reusable', '--note', 'Checked']), e => /Ambiguous run/.test(e.stderr));
    const index = JSON.parse((await command(['status', '--all'])).stdout);
    assert.equal(index.unresolvedRuns.length, 2);
    const recovered = JSON.parse((await command(['run', 'recover', 'aaaaaaaa', '--project', projects[1].id, '--confirm-reusable', '--note', 'Checked second workspace'])).stdout);
    assert.equal(recovered.id, 'aaaaaaaa-0000-4000-8000-000000000002');
    assert.equal(recovered.status, 'unknown');
    assert.equal(JSON.parse((await command(['status', '--all'])).stdout).unresolvedRuns.length, 1);
  } finally { await service.close(); }
});
