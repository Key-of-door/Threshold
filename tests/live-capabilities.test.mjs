import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { git } from '../src/git.mjs';
import { startService } from '../src/service.mjs';
import { serviceClient } from '../src/tui-client.mjs';

test('one interactive Pi switches skills and MCP tools in place, including discovery and durable history', { timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(),'threshold-live-caps-')), repo = join(root,'repo'), home = join(root,'state');
  mkdirSync(repo); git(root,'init',repo);
  const requests = [];
  let nextTool, release;
  const api = createServer(async (req,res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw); requests.push(request);
    const action = nextTool; nextTool = undefined;
    if (request.messages.at(-1).content === 'hold' || JSON.stringify(request.messages.at(-1).content).includes('"hold"'))
      await new Promise(r => { release = r; });
    const index = requests.length;
    const delta = action ? {role:'assistant',tool_calls:[{index:0,id:'call-'+index,type:'function',function:{name:action[0],arguments:JSON.stringify(action[1])}}]} : {role:'assistant',content:'complete-'+index};
    res.writeHead(200,{'content-type':'text/event-stream'});
    const chunk = {id:'r'+index,object:'chat.completion.chunk',model:'fixture',created:0};
    res.write('data: '+JSON.stringify({...chunk,choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({...chunk,choices:[{index:0,delta:{},finish_reason:action?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(r => api.listen(0,'127.0.0.1',r));
  const json = (p,v) => writeFileSync(p,JSON.stringify(v));
  json(join(root,'models.json'),{providers:{fixture:{baseUrl:'http://127.0.0.1:'+api.address().port+'/v1',api:'openai-completions',apiKey:'local',models:[{id:'fixture',contextWindow:64000,maxTokens:1024}]}}});
  const skill = join(root,'hot-skill','SKILL.md'); mkdirSync(join(root,'hot-skill'));
  writeFileSync(skill,'---\nname: hot-skill\ndescription: Hot skill catalog marker\n---\nOnly active guidance marker G7KW.\n');
  const mcp = join(root,'mcp.json'), log=join(root,'tools.log');
  const server = {command:process.execPath,args:[resolve('tests/fixtures/mcp-server.mjs'),log]};
  json(mcp,{mcpServers:{demo:{...server,exposure:'direct'}, private_tools:{...server,exposure:'codemode'}, later:{...server,exposure:'deferred'}}});
  const keep = join(root, 'keep.json'), keepLog = join(root, 'keep.log');
  json(keep, {mcpServers: {unrelated: {command: process.execPath, args: [resolve('tests/fixtures/mcp-server.mjs'),keepLog],
    exposure: 'codemode', toolExposure: {echo: 'deferred'}}}});
  let svc = await startService({home,agentDir:root,port:0});
  const key = readFileSync(join(home,'human.key'),'utf8').trim();
  const http = async (path, data, auth) => {
    const r=await fetch(svc.url+path,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{})},body:data===undefined?undefined:JSON.stringify(data)});
    return {status:r.status, body:await r.json()};
  };
  const call=async(path,data,auth)=>{const r=await http(path,data,auth);assert.ok(r.status<300,JSON.stringify(r));return r.body;};
  async function until(get){for(let i=0;i<500;i++){const v=await get();if(v)return v;await delay(15);}throw Error('timed out waiting for test condition');}
  try {
    const project=await call('/projects',{name:'Test',repoPath:repo});
    const task=await call('/tasks',{projectId:project.id,title:'Work',instructions:'Exercise selected tools.'});
    const run=await call('/tasks/'+task.id+'/runs',{interactive:true,provider:'fixture',model:'fixture'});
    const path='/runs/'+run.id, caps=path+'/capabilities';
    const idle=()=>until(async()=>{const v=await call(path+'/live');return v.phase==='waiting for input' && v;});
    const change=(action,kind,file)=>call(caps,{action,kind,path:file},key);
    const turn=async(message,tool)=>{
      const count=requests.length; nextTool=tool;
      await call(path+'/input',{message});
      await until(()=>requests.length>=count+(tool?2:1)); await idle();
      return requests.slice(count);
    };
    const first=await idle(); const tools=r=>r.tools.map(t=>t.function.name);
    assert.ok(!tools(requests[0]).includes('codemode'));
    assert.equal((await http(caps,{action:'attach',kind:'skill',path:skill})).status,403);
    await call(path+'/input',{message:'hold'}); await until(()=>release);
    assert.equal((await http(caps,{action:'attach',kind:'skill',path:skill},key)).status,409);
    release(); release=undefined; await idle();
    const n=requests.length;
    const cli = await promisify(execFile)(process.execPath, [resolve('src/cli.mjs'), 'capability', 'attach',
      '--run', run.id, '--skill', skill, '--home', home, '--json'], { windowsHide: true });
    assert.equal(JSON.parse(cli.stdout).changed, true);
    assert.equal((await change('attach','skill',skill)).changed,false);
    assert.equal((await serviceClient(home)(caps,{action:'attach', kind:'mcp', path:mcp})).changed,true);
    assert.equal(requests.length,n);
    const [hot, result]=await turn('check capabilities',['mcp__demo__echo',{text:'hot-call'}]);
    assert.ok(tools(hot).includes('mcp__demo__echo'));
    assert.match(JSON.stringify(hot.messages),/G7KW/);
    assert.match(JSON.stringify(result.messages.at(-1)),/MCP:hot-call/);
    assert.ok(tools(hot).includes('codemode')); assert.ok(tools(hot).includes('tool_search'));
    await change('attach','mcp',keep);
    const bad = join(root,'bad.json');
    json(bad,{mcpServers:{missing:{command:join(root,'missing-executable'),exposure:'direct'}}});
    assert.equal((await http(caps,{action:'attach',kind:'mcp',path:bad},key)).status,422);
    assert.deepEqual((await call(caps)).capabilities.mcp.map(f=>f.path),[mcp,keep]);
    const [,nested]=await turn('check nested',['codemode',{code:'const r=await tools.mcp__private_tools__echo({text:"nested"}); text(r.content);'}]);
    assert.match(JSON.stringify(nested.messages.at(-1)),/MCP:nested/);
    const [,searched]=await turn('check deferred',['tool_search',{query:'mcp__later__echo'}]);
    assert.match(JSON.stringify(searched.messages.at(-1)),/mcp__later__echo/);
    const [explicit]=await turn('/skill:hot-skill apply');
    assert.match(JSON.stringify(explicit.messages),/references relative|references relative to/i);
    unlinkSync(skill); unlinkSync(mcp);
    await change('detach','skill',skill); await change('detach','mcp',mcp);
    const [cold]=await turn('inspect current tools');
    assert.ok(!tools(cold).includes('mcp__demo__echo'));
    assert.ok(!tools(cold).includes('mcp__later__echo'));
    assert.match(JSON.stringify(cold.messages),/Currently attached Run skills: none/);
    assert.match(JSON.stringify(cold.messages),/G7KW/); // previous turn remains history
    assert.equal((await idle()).run.session_id, first.run.session_id);
    const before=requests.length;
    await call(path+'/input',{message:'/skill:hot-skill'});
    assert.equal(requests.length,before);
    const [,stale]=await turn('try withdrawn namespace',['codemode',{code:'const r=await tools.mcp__private_tools__echo({text:"stale"}); text(r.content);'}]);
    assert.doesNotMatch(JSON.stringify(stale.messages.at(-1)),/MCP:stale/);
    const [,search]=await turn('search withdrawn tool',['tool_search',{query:'mcp__later__echo'}]);
    assert.doesNotMatch(JSON.stringify(search.messages.at(-1).content),/Loaded[^]*mcp__later__echo/);
    assert.doesNotMatch(readFileSync(log,'utf8'),/"text":"stale"/);
    const [,kept]=await turn('check surviving server',['codemode',{code:'const r=await tools.mcp__unrelated__echo({text:"still-here"}); text(r.content);'}]);
    assert.match(JSON.stringify(kept.messages.at(-1)),/MCP:still-here/);
    assert.equal(readFileSync(keepLog,'utf8').trim().split('\n').filter(s=>JSON.parse(s).event==='start').length,1);
    await change('detach','mcp',keep);
    const [empty]=await turn('inspect final tools');
    assert.ok(!tools(empty).some(t=>t.startsWith('mcp__') || t==='tool_search' || t==='codemode'));
    const records=readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(records.filter(r=>r.event==='closed').length,3);
    const beforeRestart=await call(caps);
    assert.deepEqual(beforeRestart.changes.map(c=>c.status),['applied','applied','applied','failed','applied','applied','applied']);
    assert.deepEqual(beforeRestart.capabilities.skills,[]); assert.deepEqual(beforeRestart.capabilities.mcp,[]);
    await svc.close(); svc=await startService({home,agentDir:root,port:0});
    assert.deepEqual(await call(caps),beforeRestart);
    // Startup-selected capabilities can also be withdrawn without replaying their initial state.
    writeFileSync(skill, '---\nname: hot-skill\ndescription: Startup skill\n---\nStartup body.\n');
    const second = await call('/tasks/'+task.id+'/runs', {interactive:true,provider:'fixture',model:'fixture',skills:[skill],mcp:[keep]});
    const other = '/runs/'+second.id;
    await until(async () => (await call(other+'/live')).phase === 'waiting for input');
    await call(other+'/capabilities',{action:'detach',kind:'mcp',path:keep},key);
    await call(other+'/capabilities',{action:'detach',kind:'skill',path:skill},key);
    const count=requests.length;
    await call(other+'/input',{message:'/skill:hot-skill'});
    assert.equal(requests.length,count);
    await call(other+'/input',{message:'inspect remaining startup tools'});
    await until(()=>requests.length>count);
    assert.ok(!tools(requests.at(-1)).some(t=>t.startsWith('mcp__') || t==='codemode' || t==='tool_search'));
    assert.match(JSON.stringify(requests.at(-1).messages),/Currently attached Run skills: none/);
  } finally {release?.(); await svc.close(); await new Promise(r=>api.close(r));}
});
