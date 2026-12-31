import test from 'node:test';
import assert from 'node:assert/strict';
import register from '../src/extension.ts';

// Run the tool boundary itself. An HTTP-only test misses what actually
// reaches the model when a previous service ignores the query.
function fixture(t) {
  const saved = process.env.THRESHOLD_SERVICE_URL;
  process.env.THRESHOLD_SERVICE_URL = 'http://127.0.0.1:1';
  t.after(() => {
    if (saved === undefined) delete process.env.THRESHOLD_SERVICE_URL;
    else process.env.THRESHOLD_SERVICE_URL = saved;
  });
  const tools = {};
  register({ on() {}, registerTool(tool) { tools[tool.name] = tool; } });
  let reply;
  t.mock.method(globalThis, 'fetch', async url => reply(url));
  return (name, params, respond) => {
    reply = respond;
    return tools[name].execute('fixture', params);
  };
}

test('a missing signals route, invalid credentials, missing checkpoint and disabled wake are distinguishable', async t => {
  const run = fixture(t);
  const missing = () => Response.json({ error:'Agent route not found' }, { status:404 });
  await assert.rejects(run('read_run_signals', {}, missing), e => {
    const error = JSON.parse(e.message);
    assert.equal(error.code, 'AGENT_ROUTE_UNAVAILABLE');
    assert.equal(error.httpStatus, 404);
    assert.equal(error.retryable, false);
    assert.match(error.next, /read_task.*unknown/);
    return true;
  });
  await assert.rejects(run('read_run_signals', {}, () => Response.json({error:'Active run credential required'}, {status:401})), /HTTP 401/);
  await assert.rejects(run('read_checkpoints', {id:'missing'}, () => Response.json({error:'Checkpoint not found on this Task'}, {status:404})), /HTTP 404: Checkpoint not found/);
  const disabled = { peerWake:{wakeOnPeer:false, eligible:false, blockedReason:'disabled', remainingWakes:0} };
  const state = await run('read_run_signals', {}, () => Response.json(disabled));
  assert.deepEqual(JSON.parse(state.content[0].text), disabled);
});

test('compact, selection and delta requests withhold a silently unfiltered Board, while full and detail still work', async t => {
  const run = fixture(t), name = 'read_project_board';
  const legacy = { tasks:[{id:'a'}, {id:'b',recentMessages:[{body:'OMITTED_BODY'}]}] };
  const snapshot = { view:'compact', tasks:[{id:'a'}], delta:false, reset:false, cursor:'stamp.1', otherUnsettledRuns:[{id:'held'}] };
  for (const params of [{view:'compact'}, {taskIds:['a']}, {since:'stamp.1'}]) {
    await assert.rejects(run(name, params, () => Response.json(legacy)), e => {
      assert.equal(JSON.parse(e.message).code,'COMPACT_BOARD_UNAVAILABLE');
      assert.doesNotMatch(e.message,/OMITTED_BODY/);
      return true;
    });
  }
  await assert.rejects(run(name, {taskIds:['a']}, () => Response.json({...snapshot,...legacy})), /COMPACT_BOARD_UNAVAILABLE/);
  const chosen = await run(name, {taskIds:['a']}, url => {
    assert.deepEqual(url.searchParams.getAll('taskIds'), ['a']);
    return Response.json(snapshot);
  });
  assert.deepEqual(chosen.details, snapshot);
  const delta = {...snapshot, delta:true, tasks:[]};
  assert.deepEqual((await run(name, {taskIds:['a'], since:'stamp.1'}, () => Response.json(delta))).details, delta);
  assert.equal((await run(name, {since:'stamp.1'}, () => Response.json({...snapshot,reset:true}))).details.reset,true);
  assert.deepEqual((await run(name, {}, () => Response.json(legacy))).details, legacy);
  const detail = { task:{id:'a'}, messages:{messages:[{target_run_id:'x',delivery_state:'accepted'}]} };
  const result = await run(name, {taskId:'a'}, () => Response.json(detail));
  assert.match(result.details.messages.deliveryMeaning,/Pi acknowledged the prompt/);
});

test('an older send receipt proves storage but cannot supply recipient eligibility or processing', async t => {
  const run = fixture(t);
  const reply = await run('send_message', {targetRunId:'r',body:'hi'}, () => Response.json({id:1,target_run_id:'r',delivery_state:'pending'}));
  assert.equal(reply.details.messageStored, true);
  assert.equal(reply.details.recipientWake, null);
  assert.ok(!('turnStarted' in reply.details));
  assert.match(reply.details.deliveryMeaning, /if eligible/);
});
