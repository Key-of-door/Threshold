import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../src/store.mjs';
import { display } from '../src/cli-display.mjs';

test('large synthetic Project compares complete, focused and unchanged snapshots including two occupied worktrees', t => {
  const s = openStore(':memory:');
  t.after(() => s.close());
  const p = s.createProject('load-test','/example');
  const tasks = Array.from({ length:89 }, (_,i) => s.createTask(p.id,'Test '+i,'task'.repeat(115)));
  const runs = Array.from({ length:516 }, (_,i) => s.startRun(tasks[i%89].id,'fixture','fixture','objective'.repeat(35),undefined,'/workspace/'+i));
  for (let i=0;i<1075;i++) {
    const r = runs[i%runs.length];
    s.checkpoint(r.task_id,r.id,'summary'.repeat(220),{});
  }
  for (let i=0;i<850;i++) {
    const r = runs[i%runs.length];
    s.sendMessage(r.task_id,'message'.repeat(50),r.id);
  }
  for (const r of runs.slice(0,-2)) s.endRun(r.id,{ code:0 });
  const read = query => s.board(p.id,new URLSearchParams(query));
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const taskIds = tasks.slice(0,5).map(task => task.id).join(',');
  const full = read({}), compact = read({ view:'compact' }), focused = read({ taskIds }), delta = read({ taskIds,since:focused.cursor });
  t.diagnostic(JSON.stringify({ full:bytes(full), compact:bytes(compact), focused:bytes(focused), delta:bytes(delta) }));
  assert.ok(bytes(focused) < bytes(full)/10);
  assert.ok(bytes(delta) < bytes(focused));
  assert.equal(delta.tasks.length,0);
  assert.deepEqual(delta.otherUnsettledRuns.map(run => run.id),runs.slice(-2).reverse().map(run => run.id));
});

test('upgrading v13 preserves existing evidence and never infers a child exit from a restart', t => {
  const home = mkdtempSync(join(tmpdir(),'threshold-summary-'));
  const path = join(home,'db');
  let s = openStore(path);
  t.after(() => { s.close(); rmSync(home,{ recursive:true,force:true }); });
  const p = s.createProject('P',home), task = s.createTask(p.id,'T','I');
  const run = s.startRun(task.id,'provider','model');
  const c = s.checkpoint(task.id,run.id,'old',{});
  s.db.exec('DROP TABLE run_evidence; PRAGMA user_version=13');
  s.close();
  s = openStore(path);
  assert.equal(s.run(run.id).status,'unknown');
  assert.equal(s.evidence(run.id).lastCheckpointId,c.id);
  assert.equal(s.evidence(run.id).summary,null);
  assert.equal(s.evidence(run.id).endDelivery,null);
  assert.ok(s.worktreeOccupied(home));
});

test('a focused Board reads only selected summaries and still exposes all occupied workspaces', t => {
  const home = mkdtempSync(join(tmpdir(), 'threshold-board-'));
  const file = join(home,'state.db');
  let s = openStore(file);
  t.after(() => { s.close(); rmSync(home,{ recursive:true, force:true }); });
  const p = s.createProject('P',home);
  const tasks = Array.from({ length: 89 }, (_,i) => s.createTask(p.id,'Task '+i,'hidden instructions'));
  const ids = tasks.slice(0,5).map(t => t.id);
  const outside = s.startRun(tasks[88].id,'provider','model','hidden objective');
  const other = s.createTask(s.createProject('Other',home+'2').id,'Foreign','unrelated');
  for (const task of tasks) {
    s.sendMessage(task.id,'hidden message');
    s.checkpoint(task.id,null,'hidden summary'.repeat(80),{});
  }
  const full = s.board(p.id);
  assert.match(JSON.stringify(full),/hidden summary/);
  const read = (since,taskIds=ids) => s.board(p.id,new URLSearchParams({ taskIds:taskIds.join(','), ...(since ? { since } : {}) }));
  s.fullBoard = s.context = () => assert.fail('compact must not materialize full context');
  const first = read();
  assert.equal(first.totalTasks,89);
  assert.equal(first.omittedTasks,84);
  assert.equal(first.tasks.length,5);
  assert.equal(first.otherUnsettledRuns[0].id,outside.id);
  assert.doesNotMatch(JSON.stringify(first),/hidden|Foreign/);
  assert.ok(JSON.stringify(first).length < JSON.stringify(full).length/10);
  assert.match(display({ ...first, resources:{ unsettled:1, started:1 } }),/occupied workspaces/);
  assert.throws(() => read(null,[other.id]), /belong/);
  assert.throws(() => read('garbage'), /cursor/);
  const empty = read(first.cursor,[...ids].reverse());
  assert.ok(empty.delta);
  assert.equal(empty.tasks.length,0);
  assert.equal(empty.otherUnsettledRuns.length,1);
  s.sendMessage(ids[2],'change');
  s.reviseTask(ids[2],1,'updated');
  const c = s.checkpoint(ids[3],null,'changed',{});
  const delta = read(first.cursor);
  assert.deepEqual(delta.tasks.map(t => t.id),[ids[3],ids[2]]);
  assert.equal(delta.tasks[0].checkpointId,c.id);
  assert.equal(delta.tasks[1].revision,2);
  assert.equal(delta.tasks[1].messageInbox.count,2);
  assert.ok(read(delta.cursor,ids.slice(0,2)).reset);
  s.close(); s = openStore(file);
  const reset = read(delta.cursor);
  assert.equal(reset.reset,true);
  assert.equal(reset.tasks.length,5);
  assert.equal(reset.otherUnsettledRuns[0].status,'unknown');
  s.recoverWorkspace(outside.id,'verified');
  assert.deepEqual(read(reset.cursor).otherUnsettledRuns,[]);
});

test('historical checkpoint paging stays anchored while new checkpoints arrive', t => {
  const s = openStore(':memory:');
  t.after(() => s.close());
  const p = s.createProject('project','root');
  const a = s.createTask(p.id,'a','a'), b = s.createTask(p.id,'b','b');
  const old = s.checkpoint(a.id,null,'historical'.repeat(91),{ head:'abc' });
  const page = (before=null,id=null,task=a.id) => s.readCheckpoints(task,{ before,id,limit:1 });
  const recent = s.checkpoint(a.id,null,'recent',{});
  assert.equal(page().nextBefore,recent.id);
  s.checkpoint(a.id,null,'new',{});
  const next = page(recent.id);
  assert.equal(next.nextBefore,null);
  assert.equal(next.checkpoints[0].id,old.id);
  assert.equal(next.checkpoints[0].truncated,true);
  assert.equal(page(null,old.id).checkpoint.summary,old.summary);
  assert.match(display(page(null,old.id)),/abc/);
  assert.match(display(next),/historical/);
  assert.throws(() => page(old.id,null,b.id),/not found/);
  assert.throws(() => page(null,old.id,b.id),/not found/);
  assert.equal(s.context(a.id).checkpoint.summary,'new');
});
