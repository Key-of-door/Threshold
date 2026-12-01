import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { git } from '../src/git.mjs';
import { startService } from '../src/service.mjs';
import { serviceClient } from '../src/tui-client.mjs';
import { ThresholdTui } from '../src/tui.mjs';
import { fixtureProvider } from './fixtures/pi-provider.mjs';

test('real Pi keeps one goal session across progress, waiting, a Task edit and an addressed peer wake', async () => {
  const root = mkdtempSync(join(tmpdir(), 'threshold-goal-')), home = join(root, 'state');
  const repo = join(root, 'repo'), peerTree = join(root, 'review');
  git(root, 'init', repo);
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'seed');
  git(repo, 'worktree', 'add', '--detach', peerTree, 'HEAD');
  const requests = { primary: [], peer: [] }, next = 'Check the parser fixture.', claim = 'Peer checked the empty-input case.';
  let primary;
  const api = await fixtureProvider(root, requests, (request, index) => {
    if (request.model === 'peer') return index === 0 ? ['send_message', { targetRunId: primary.id, body: claim }] : null;
    switch (index) {
      case 1: return ['report_goal_turn', { outcome: 'continue', note: next }];
      case 3: return ['report_goal_turn', { outcome: 'wait_for_peer', note: 'Wait for the reviewer.' }];
      case 5: return ['read_task', {}];
      case 6: return ['report_goal_turn', { outcome: 'completed', note: 'Checked the updated criteria and the review.' }];
    }
  });
  const call = serviceClient(home);
  let service, app;
  const idle = async id => (await call('/runs/'+id+'/live')).phase === 'waiting for input';
  const goal = () => call('/runs/'+primary.id+'/goal');
  const wait = async check => {
    for (let i = 0; i < 500; i++) { if (await check()) return; await delay(50); }
    assert.fail('Expected goal or worker state was not reached');
  };
  const command = async text => { app.runCommandEditor(); app.editor.setText(text); await app.saveEdit(); assert.ok(!app.error, app.error); };
  try {
    service = await startService({ home, agentDir: root, port: 0 });
    const project = await call('/projects', { name: 'Goal fixture', repoPath: repo });
    const task = await call('/tasks', { projectId: project.id, title: 'Parser', instructions: 'Review the fixture.' });
    const start = '/tasks/'+task.id+'/runs';
    primary = await call(start, { provider: 'fixture', model: 'primary', interactive: true, wakeOnPeer: true, workspacePath: repo });
    const path = '/runs/'+primary.id;
    await wait(() => idle(primary.id));
    const initial = await call(path);
    assert.deepEqual(await goal(), { status: 'off', turns: 0 });
    app = new ThresholdTui({ home, cwd: repo, options: { ascii: true }, terminal: { columns: 120, rows: 40 } });
    await app.openRun(primary.id); await command('/goal');
    await wait(async () => (await goal()).status === 'waiting_for_peer' && await idle(primary.id));
    assert.equal((await goal()).turns, 2);
    assert.equal(requests.primary.length, 5);
    assert.match(JSON.stringify(requests.primary[1].messages), /Goal mode is enabled for this turn/);
    assert.ok(JSON.stringify(requests.primary[3].messages.slice(-3)).includes(next));
    await command('/goal status');
    assert.match(app.notice, /Goal waiting for peer.*Wait for the reviewer/);
    await call('/tasks/'+task.id+'/revisions', { expectedRevision: 1, instructions: 'Verify the empty-input case.' });
    assert.equal(requests.primary.length, 5);
    const peer = await call(start, { provider: 'fixture', model: 'peer', workspacePath: peerTree });
    await wait(async () => (await goal()).reason === 'completed' && await idle(primary.id));
    const finished = await goal();
    assert.deepEqual([finished.status, finished.turns], ['paused', 3]);
    assert.equal(requests.primary.length, 8);
    const evidence = (await call('/tasks/'+task.id+'/messages')).messages[0];
    assert.deepEqual([evidence.from_run_id, evidence.target_run_id, evidence.delivery_state], [peer.id, primary.id, 'accepted']);
    const wake = JSON.stringify(requests.primary[5].messages);
    assert.ok(wake.includes(claim)); assert.match(wake, /Task instructions v2/);
    assert.match(JSON.stringify(requests.primary[6].messages.at(-1)), /Verify the empty-input case/);
    const live = await call(path+'/live');
    assert.equal(live.events.filter(event => event.type === 'input').length, 0);
    assert.equal(live.run.session_id, initial.session_id); assert.equal(live.run.workspace_path, initial.workspace_path);
    const snapshot = await call('/tasks/'+task.id);
    assert.equal(snapshot.task.status, 'in_progress'); assert.equal(snapshot.recentRuns.length, 2);
    assert.deepEqual(snapshot.controlled.decisions, []);
    await command('/goal');
    await wait(async () => (await goal()).reason === 'no_decision' && await idle(primary.id));
    const preview = await call(path+'/fresh');
    const fresh = await call(path+'/fresh', { confirmation: preview.confirmation });
    await wait(() => idle(fresh.id));
    assert.deepEqual(await call('/runs/'+fresh.id+'/goal'), { status: 'off', turns: 0 });
    await service.close(); service = await startService({ home, agentDir: root, port: 0 });
    assert.equal((await goal()).reason, 'no_decision');
  } finally { app?.close(); await service?.close(); await new Promise(resolve => api.close(resolve)); }
});
