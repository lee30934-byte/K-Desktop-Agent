import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import ts from 'typescript';
import { DotDispatcher, type DotRequest } from '../src/dotBridge.ts';
// @ts-ignore JavaScript adapter intentionally has no runtime dependency.
import { connect, request, receipt, rpc } from './dot-bridge.mjs';

const tick = () => new Promise(r => setTimeout(r, 5));
const req = (action: DotRequest['action'], extra = {}): DotRequest => ({ id:randomUUID(),session:randomUUID(),conversationId:randomUUID(),action,createdAt:Date.now(),text:'change',mode:'steer',...extra });
test('status stays available during work, and stop cancels older waiting instructions', async () => {
  let finish!: () => void;const waiting=new Promise<void>(r=>{finish=r;});const calls:string[]=[];
  const d=new DotDispatcher({status:async()=>({state:'running'}),send:async(_id,text)=>{calls.push(text);if(text==='first') await waiting;},stop:async()=>{calls.push('stop');}},async()=>true);
  const t=Date.now();const a=d.dispatch(req('send',{text:'first',createdAt:t}));await tick();
  const b=d.dispatch(req('send',{text:'old',createdAt:t+1}));
  const stop=d.dispatch(req('stop',{createdAt:t+2}));
  assert.deepEqual(await d.dispatch(req('status')),{state:'running'});
  assert.equal((await Promise.race([stop,new Promise((_,reject)=>setTimeout(()=>reject(Error('stop blocked by send')),300))]) as any).state,'stopped');
  finish();await a;assert.equal((await b as any).state,'cancelled');await stop;
  assert.deepEqual(calls,['first','stop']);
});
test('revocation, handler errors and duplicate ids never dispatch another mutation', async () => {
  let valid=true,count=0;const r=req('send');
  const d=new DotDispatcher({status:async()=>null,send:async()=>{count++;throw Error('engine blocked');},stop:async()=>{}},async()=>valid);
  await assert.rejects(d.dispatch(r),/blocked/);await d.dispatch(r);assert.equal(count,1);
  valid=false;await assert.rejects(d.dispatch(req('stop')),/revoked/);
});
test('requests that expire before execution cannot mutate work', async()=>{
  const d=new DotDispatcher({status:async()=>null,send:async()=>{throw Error('must not execute');},stop:async()=>{throw Error('must not execute');}},async()=>true);
  await assert.rejects(d.dispatch(req('send',{createdAt:1})),/expired/);
});
test('a later manual stop cancels an unpolled voice instruction',async()=>{
  const d=new DotDispatcher({canSend:()=>false,status:async()=>null,send:async()=>{throw Error('must not execute');},stop:async()=>{}},async()=>true);
  assert.equal((await d.dispatch(req('send')) as any).state,'cancelled');
});
async function fixture() {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'kda-dot-node-'));
  const session=randomUUID(), conversationId=randomUUID();
  await fs.mkdir(path.join(root,session));
  const c={enabled:true,session,conversationId,heartbeatMs:Date.now()};
  await fs.writeFile(path.join(root,'connection.json'),JSON.stringify(c));
  return {root,c,dir:path.join(root,session)};
}
test('disabled, stale, wrong-conversation and wrong-session calls fail before enqueue', async()=>{
  const {root,c,dir}=await fixture();
  await assert.rejects(request(root,{action:'send',text:'hello',id:randomUUID(),session:c.session,conversationId:randomUUID()}),/match/);
  await assert.rejects(request(root,{action:'stop',id:randomUUID(),conversationId:c.conversationId,session:randomUUID()}),/session/);
  assert.equal((await fs.readdir(dir)).length,0);
  await fs.writeFile(path.join(root,'connection.json'),JSON.stringify({...c,heartbeatMs:1}));
  await assert.rejects(connect(root),/stale/);
  await fs.writeFile(path.join(root,'connection.json'),JSON.stringify({enabled:false}));
  await assert.rejects(connect(root),/disabled/);
});
test('real file adapter preserves one request across retries and rejects conflicting reuse',async()=>{
  const {root,c,dir}=await fixture();const id=randomUUID();
  const input={action:'send',id,session:c.session,conversationId:c.conversationId,text:'안녕',mode:'steer'};
  const first=await request(root,input,{timeoutMs:1});assert.equal(first.state,'pending');
  const bytes=await fs.readFile(path.join(dir,`${id}.request.json`),'utf8');
  await request(root,input,{timeoutMs:1});assert.equal(await fs.readFile(path.join(dir,`${id}.request.json`),'utf8'),bytes);
  await assert.rejects(request(root,{...input,text:'different'}),/another command/);
  await fs.writeFile(path.join(dir,`${id}.claim.json`),'{}');
  assert.equal((await receipt(root,c.session,id)).state,'outcome_unknown');
  await fs.writeFile(path.join(dir,`${id}.response.json`),JSON.stringify({id,ok:true,result:{state:'submitted'}}));
  assert.equal((await request(root,input)).result.state,'submitted');
  assert.equal((await fs.readdir(dir)).filter(x=>x.endsWith('.request.json')).length,1);
});
test('MCP errors are explicit; initialization and tool discovery need no live connection',async()=>{
  assert.equal((await rpc('/offline',{id:1,method:'initialize'})).result.serverInfo.name,'kda-dot-bridge');
  assert.equal((await rpc('/offline',{id:2,method:'tools/list'})).result.tools.length,4);
  assert.equal(await rpc('/offline',{method:'notifications/initialized'}),null);
  const r=await rpc('/offline',{id:3,method:'tools/call',params:{name:'kda_send',arguments:{}}});assert.equal(r.result.isError,true);
});
test('failed native receipts reach callers promptly as errors',async()=>{
  const {root,c,dir}=await fixture();const id=randomUUID();
  await fs.writeFile(path.join(dir,`${id}.response.json`),JSON.stringify({id,ok:false,error:'stop unconfirmed',result:{state:'failed'}}));
  const r=await rpc(root,{id:9,method:'tools/call',params:{name:'kda_stop',arguments:{session:c.session,conversationId:c.conversationId,requestId:id}}});
  assert.equal(r.result.isError,true);assert.match(r.result.content[0].text,/stop unconfirmed/);
});
test('MCP stdio subprocess returns discovery JSON without banners or account access',async()=>{
  const child=spawn(process.execPath,['scripts/dot-bridge.mjs','mcp','--root',path.join(os.tmpdir(),'kda-dot-offline')],{stdio:['pipe','pipe','pipe']});
  let out='',err='';child.stdout.on('data',b=>{out+=b;});child.stderr.on('data',b=>{err+=b;});
  child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/list'})+'\n');
  const code=await new Promise(r=>child.on('close',r));assert.equal(code,0);assert.equal(err,'');assert.equal(JSON.parse(out).result.tools.length,4);
});

// Resolve the real JSX binding, including a shared object used by desktop and mobile.
async function appHandlers(deps: Record<string,unknown>) {
  const source=ts.createSourceFile('App.tsx',await fs.readFile(new URL('../src/App.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let expression='';function walk(node: ts.Node) {
    if(ts.isJsxSelfClosingElement(node) && node.tagName.getText(source)==='AssistantWidget') {
      const prop=node.attributes.properties.find(p=>ts.isJsxAttribute(p) && p.name.getText(source)==='handlers') as ts.JsxAttribute;
      expression=(prop.initializer as ts.JsxExpression).expression!.getText(source);
    }ts.forEachChild(node,walk);
  }walk(source);assert.ok(expression);
  if (/^[A-Za-z_$][\w$]*$/.test(expression)) {
    const binding = expression; let initializer = '';
    function resolve(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === binding && node.initializer)
        initializer = node.initializer.getText(source);
      ts.forEachChild(node, resolve);
    }
    resolve(source); assert.ok(initializer, 'JSX handlers must resolve to a real App initializer'); expression = initializer;
  }
  const js=ts.transpile(`(${expression})`,{target:ts.ScriptTarget.ES2020});
  const scope={codexElicitations:[],...deps};
  return new Function(...Object.keys(scope),`return ${js}`)(...Object.values(scope));
}
test('actual App handlers pin target id and propagate an unconfirmed stop as failure',async()=>{
  const sent:any[]=[];let active=true;
  const control={runs:new Map(),paused:new Set(),allPaused:false,queues:new Map(),isActive:()=>active};
  const h=await appHandlers({conversationTurnGateRef:{current:control},handleSendMessage:async(...a:any[])=>{sent.push(a);},stopConversation:async()=>{},activeConversationIdRef:{current:'other-tab'},getMessagesForView:async()=>({messages:[]}),messagesRef:{current:[]}});
  await h.send('paired','hello','steer');assert.deepEqual(sent,[['hello',[],{conversationId:'paired',mode:'steer'}]]);
  await assert.rejects(h.stop('paired'),/정지 확인 실패/);
  active=false;control.paused.add('paired');await h.stop('paired');
});

test('desktop avatar and mobile bridge use the same actual App handler object', async () => {
  const source = ts.createSourceFile('App.tsx', await fs.readFile(new URL('../src/App.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const bindings = new Map<string, string>();
  function walk(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node) && ['AssistantWidget', 'MobileDesktopBridge'].includes(node.tagName.getText(source))) {
      const prop = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(source) === 'handlers') as ts.JsxAttribute;
      bindings.set(node.tagName.getText(source), (prop.initializer as ts.JsxExpression).expression!.getText(source));
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  assert.equal(bindings.size, 2); assert.equal(bindings.get('AssistantWidget'), bindings.get('MobileDesktopBridge'));
});
test('actual App status exposes only the pinned conversation and marks streaming output',async()=>{
  const control={runs:new Map(),paused:new Set(),allPaused:false,queues:new Map()};
  const h=await appHandlers({conversationTurnGateRef:{current:control},activeConversationIdRef:{current:'paired'},messagesRef:{current:[{id:'answer',role:'assistant',timestamp:1,streaming:true,content:'partial'}]},getMessagesForView:async()=>{throw Error('unexpected other-chat read');}});
  const s=await h.status('paired');assert.equal(s.conversationId,'paired');assert.equal(s.latestAssistant.streaming,true);assert.equal(s.latestAssistant.text,'partial');
});
test('actual App manual/global stop timestamps invalidate older queued voice work',async()=>{
  const h=await appHandlers({dotGlobalStopAtRef:{current:20},dotStoppedAtRef:{current:new Map([['paired',30]])}});
  assert.equal(h.canSend(req('send',{conversationId:'paired',createdAt:29})),false);
  assert.equal(h.canSend(req('send',{conversationId:'paired',createdAt:31})),true);
  assert.equal(h.canSend(req('send',{conversationId:'other',createdAt:19})),false);
});

test('actual voice global stop uses the same App stop handler without changing approvals',async()=>{
  let calls=0;
  const h=await appHandlers({handleHardStop:async()=>{calls++;}});
  await h.stopAll();assert.equal(calls,1);
});

test('actual status identifies pending approval only for the pinned conversation',async()=>{
  const control={runs:new Map(),paused:new Set(),allPaused:false,queues:new Map()};
  const h=await appHandlers({conversationTurnGateRef:{current:control},activeConversationIdRef:{current:'paired'},messagesRef:{current:[]},
    getMessagesForView:async()=>({messages:[]}),codexElicitations:[{conversation_id:'paired',expiresAt:Date.now()+60000}]});
  assert.equal((await h.status('paired')).approvalPending,true);
  assert.equal((await h.status('other')).approvalPending,false);
});

test('headless rename requires exact project, existing label, and an explicit current session', async () => {
  const { root, c, dir } = await fixture();
  const projectId = randomUUID(), id = randomUUID();
  const input = { action:'rename_folder', id, session:c.session, projectId, expectedName:'Old', newName:'New' };
  await assert.rejects(request(root,input), /scope/);
  await fs.writeFile(path.join(root,'connection.json'), JSON.stringify({...c,conversationId:'*',heartbeatMs:Date.now()}));
  await assert.rejects(request(root,{...input,session:randomUUID()}), /session/);
  await assert.rejects(request(root,{...input,conversationId:c.conversationId}), /required/);
  await assert.rejects(request(root,{...input,action:'rename_conversation'}), /required/);
  await assert.rejects(request(root,{...input,expectedName:''}), /label/);
  await assert.rejects(request(root,{...input,newName:' bad '}), /label/);
  await assert.rejects(request(root,{...input,newName:'a\nb'}), /label/);
  assert.deepEqual(await fs.readdir(dir),[]);
  assert.equal((await request(root,input,{timeoutMs:1})).state,'pending');
  const file = path.join(dir,`${id}.request.json`);
  const payload = JSON.parse(await fs.readFile(file,'utf8'));
  assert.deepEqual({...payload,createdAt:undefined},{id,session:c.session,conversationId:'',action:'rename_folder',projectId,expectedName:'Old',newName:'New',createdAt:undefined});
  await assert.rejects(request(root,{...input,newName:'Other'}), /already belongs/);
});
test('unscoped dispatcher cannot turn a rename into a stop', async () => {
  const d = new DotDispatcher({status:async()=>null,send:async()=>{},stop:async()=>{assert.fail('stop called');}},async()=>true);
  await assert.rejects(d.dispatch(req('rename_folder')), /requires a scoped connection/);
});

test('actual O2 rename handler needs label permission and updates only the pinned title', async () => {
  const projectId=randomUUID(), conversationId=randomUUID(), session=randomUUID();
  let calls=0, allowed=false, revoked=false;
  let rows=[{id:conversationId,folderId:projectId,title:'Old',other:'untouched'}, {id:'other',folderId:projectId,title:'Old',other:'keep'}];
  const handler=await appHandlers({
    dotLabelWritesAllowed:()=>allowed,
    invoke:async()=>({enabled:!revoked,session,conversationId:'*'}),
    renameProjectLabel:async(target:any, expected:any, name:any)=>{
      assert.deepEqual(target,{projectId,conversationId});
      assert.equal(expected,'Old');assert.equal(name,'New');calls++;
    },
    setConversations:(fn:any)=>{rows=fn(rows);},
    buildFolderContext:async()=>assert.fail('metadata writes must not load project prompts'),
  });
  const r=req('rename_conversation',{projectId,conversationId,session,expectedName:'Old',newName:'New'});
  await assert.rejects(handler.scoped(r), /not enabled/);
  allowed=true;revoked=true;
  await assert.rejects(handler.scoped(r), /revoked/);
  revoked=false;
  assert.deepEqual(await handler.scoped(r),{state:'renamed',projectId,conversationId,name:'New'});
  assert.equal(calls,1);
  assert.deepEqual(rows.map(x=>[x.title,x.other]),[['New','untouched'],['Old','keep']]);
});

test('inventory paging is scoped and pin changes are explicit, never toggles', async () => {
  const { root, c, dir } = await fixture();
  const projectId=randomUUID(), id=randomUUID();
  await assert.rejects(request(root,{action:'list_projects'}),/scope/);
  await fs.writeFile(path.join(root,'connection.json'),JSON.stringify({...c,conversationId:'*',heartbeatMs:Date.now()}));
  await assert.rejects(request(root,{action:'list_projects',projectId}),/required/);
  await assert.rejects(request(root,{action:'list_conversations',page:0}),/required/);
  await assert.rejects(request(root,{action:'list_projects',page:1001}),/page/);
  assert.deepEqual(await fs.readdir(dir),[]);
  await request(root,{action:'list_projects',id,page:1},{timeoutMs:1});
  const raw=JSON.parse(await fs.readFile(path.join(dir,`${id}.request.json`),'utf8'));
  assert.equal(raw.projectId,'');assert.equal(raw.conversationId,'');assert.equal(raw.page,1);
  const pin={action:'set_pin',projectId,conversationId:c.conversationId,session:c.session,id:randomUUID(),pinned:true};
  await assert.rejects(request(root,pin),/old and new/);
  await request(root,{...pin,expectedPinned:false},{timeoutMs:1});
  const pr=JSON.parse(await fs.readFile(path.join(dir,`${pin.id}.request.json`),'utf8'));
  assert.equal(pr.expectedPinned,false);assert.equal(pr.pinned,true);
});

test('organization and queue actions serialize exact targets, never a generic operation', async () => {
  const {root,c,dir}=await fixture();
  const projectId=randomUUID(), item=randomUUID(), id=randomUUID();
  await fs.writeFile(path.join(root,'connection.json'), JSON.stringify({...c,conversationId:'*',heartbeatMs:Date.now()}));
  const rootFolder={action:'create_folder',newName:'New root',id,session:c.session};
  await request(root,rootFolder,{timeoutMs:1});
  const row=JSON.parse(await fs.readFile(path.join(dir,`${id}.request.json`),'utf8'));
  assert.equal(row.projectId,''); assert.equal(row.conversationId,''); assert.equal(row.newName,'New root');
  await assert.rejects(request(root,{...rootFolder,action:'create_conversation'}),/required/);
  const move={action:'move_folder',projectId,destination:'',id:randomUUID(),session:c.session};
  await assert.rejects(request(root,move),/move targets/);
  await request(root,{...move,expectedParent:item},{timeoutMs:1});
  const queue={action:'queue_cancel',projectId,conversationId:c.conversationId,id:randomUUID(),session:c.session};
  await assert.rejects(request(root,{...queue,expectedQueueId:''}),/exact queue item/i);
  await request(root,{...queue,expectedQueueId:item},{timeoutMs:1});
});
test('actual queue handler rejects stale folder and queue ID; status omits content and cancel selects one',async()=>{
  const projectId=randomUUID(), conversationId=randomUUID(), session=randomUUID(), first=randomUUID(), second=randomUUID();
  let liveProject=projectId, allowed=true, saves=0;
  const list=[{id:first,queuedAt:10,mode:'queue',text:'private 1'},{id:second,queuedAt:11,mode:'queue',text:'private 2'}];
  const queues=new Map([[conversationId,list]]);
  const h=await appHandlers({
    DOT_QUEUE_PERMISSION:'queue', dotOperationAllowed:()=>allowed,
    invoke:async()=>({enabled:true,session,conversationId:'*'}),
    getConversationFolderState:async()=>({folderId:liveProject}), dotMovesInFlight:{current:new Set()},
    conversationTurnGateRef:{current:{paused:new Set(),allPaused:false,queues,
      remove:(cid:string,id:string)=>queues.set(cid,queues.get(cid)!.filter(q=>q.id!==id))}},
    workspaceReadyRef:{current:true}, draftSendSettingsRef:{current:new Map()}, syncControl:()=>{saves++;}, workspaceWritesRef:{current:Promise.resolve()},
  });
  const r=req('queue_list',{projectId,conversationId,session});
  const listed=await h.scoped(r);
  assert.equal(listed.queue.length,2); assert.equal('text' in listed.queue[0],false);
  const cancel={...r,action:'queue_cancel',expectedQueueId:second};
  allowed=false;await assert.rejects(h.scoped(cancel),/not enabled/);allowed=true;
  liveProject=randomUUID();await assert.rejects(h.scoped(cancel),/binding/);liveProject=projectId;
  await assert.rejects(h.scoped({...cancel,expectedQueueId:randomUUID()}),/no longer/);
  assert.deepEqual(await h.scoped(cancel),{state:'queue_item_cancelled',id:second});
  assert.deepEqual(queues.get(conversationId)!.map(q=>q.id),[first]);assert.equal(saves,1);
});

test('timed jobs require a future UTC instant, exact scope, and a stable authorization receipt', async()=>{
 const {root,c,dir}=await fixture();
 await fs.writeFile(path.join(root,'connection.json'), JSON.stringify({...c,conversationId:'*',heartbeatMs:Date.now()}));
 const input={action:'schedule_once',projectId:randomUUID(),conversationId:c.conversationId,id:randomUUID(),session:c.session,text:'Run one approved job',dueAt:Date.now()+60000};
 await assert.rejects(request(root,{...input,dueAt:Date.now()-1}),/invalid timed job/i);
 await assert.rejects(request(root,{...input,session:randomUUID()}),/session/);
 await assert.rejects(request(root,{...input,action:'schedule_cancel'}),/exact schedule ID/i);
 await request(root,input,{timeoutMs:1});
 const s=JSON.parse(await fs.readFile(path.join(dir,`${input.id}.request.json`),'utf8'));
 assert.equal(s.dueAt,input.dueAt); assert.equal(s.projectId,input.projectId); assert.equal(s.text,input.text);
 await assert.rejects(request(root,{...input,text:'Different task'}),/another command/);
 const listId=randomUUID();
 await request(root,{action:'schedule_list',id:listId,projectId:input.projectId,conversationId:c.conversationId},{timeoutMs:1});
 const l=JSON.parse(await fs.readFile(path.join(dir,`${listId}.request.json`),'utf8'));
 assert.equal(l.page,0); assert.equal('text' in l,false);
});

test('recurring jobs keep cadence, count, scope and series id explicit', async()=>{
 const {root,c,dir}=await fixture();
 await fs.writeFile(path.join(root,'connection.json'),JSON.stringify({...c,conversationId:'*',heartbeatMs:Date.now()}));
 const i={action:'schedule_repeat',projectId:randomUUID(),conversationId:c.conversationId,id:randomUUID(),
  session:c.session,text:'fixture only',dueAt:Date.now()+60_000,cadence:'weekly',occurrenceCount:4};
 await assert.rejects(request(root,{...i,cadence:'hourly'}),/recurrence/);
 await assert.rejects(request(root,{...i,occurrenceCount:1}),/recurrence/);
 await assert.rejects(request(root,{...i,occurrenceCount:54}),/recurrence/);
 await request(root,i,{timeoutMs:1});
 const job=JSON.parse(await fs.readFile(path.join(dir,`${i.id}.request.json`),'utf8'));
 assert.equal(job.id,i.id);assert.equal(job.cadence,'weekly');assert.equal(job.occurrenceCount,4);
 await assert.rejects(request(root,{...i,occurrenceCount:5}),/another command/);
 const cancel={...i,action:'schedule_cancel_series',id:randomUUID()};
 await assert.rejects(request(root,cancel),/exact schedule ID/i);
 await request(root,{...cancel,scheduleId:i.id},{timeoutMs:1});
 const requestBody=JSON.parse(await fs.readFile(path.join(dir,`${cancel.id}.request.json`),'utf8'));
 assert.equal(requestBody.scheduleId,i.id); assert.equal('text' in requestBody,false);
});
test('scoped start and stop receipts use only the requested conversation and exact active turn',async()=>{
 const projectId=randomUUID(), conversationId=randomUUID(), turnId=randomUUID(), session=randomUUID();
 const started:any[]=[], stopped:any[]=[];
 const h=await appHandlers({
  getConversationFolderState:async(id:string)=>{assert.equal(id,conversationId);return {folderId:projectId};},
  buildFolderContext:async(id:string,opts:any)=>{assert.equal(id,conversationId);assert.equal(opts.expectedFolderId,projectId);assert.equal(opts.allowAttachments,false);},
  conversationTurnGateRef:{current:{isActive:()=>false,runs:new Map(),paused:new Set(),queues:new Map()}},
  invoke:async()=>({enabled:true,session,conversationId:'*'}),
  requestConversationStop:async(...args:any[])=>{stopped.push(args);},
  handleSendMessage:async(text:string,_:any,opts:any)=>{started.push([text,opts.conversationId,opts.scoped.projectId]);opts.scoped.submitted(turnId);},
 });
 assert.deepEqual(await h.scoped(req('send',{projectId,conversationId,session,mode:'queue',text:'fixture only'})),{state:'submitted',turnId});
 assert.deepEqual(await h.scoped(req('stop',{projectId,conversationId,session,expectedTurnId:turnId})),{state:'stopped',turnId});
 await assert.rejects(h.scoped(req('stop',{projectId,conversationId,session:randomUUID(),expectedTurnId:turnId})),/revoked/);
 assert.deepEqual(started,[['fixture only',conversationId,projectId]]);
 assert.deepEqual(stopped,[[conversationId,turnId]]);
});

test('root adapter requires all-project pairing and exact typed root scope', async()=>{
 const {root,c,dir}=await fixture();
 const input={action:'root_status',session:c.session,conversationId:randomUUID(),id:randomUUID()};
 await assert.rejects(request(root,input),/all-project/);
 await fs.writeFile(path.join(root,'connection.json'),JSON.stringify({...c,conversationId:'*',heartbeatMs:Date.now()}));
 await assert.rejects(request(root,{...input,projectId:randomUUID()}));
 await assert.rejects(request(root,{...input,conversationId:'bad'}));
 await assert.rejects(request(root,{...input,action:'root_send',mode:'steer',text:'fixture only'}));
 await assert.rejects(request(root,{...input,action:'root_stop'}));
 await assert.rejects(request(root,{...input,action:'root_move',destination:''}));
 await request(root,input,{timeoutMs:1});
 const body=JSON.parse(await fs.readFile(path.join(dir,`${input.id}.request.json`),'utf8'));
 assert.equal(body.action,'root_status'); assert.equal(body.projectId,'');
 assert.equal(body.conversationId,input.conversationId); assert.equal('text' in body,false);
});
test('real root handler distinguishes SQL NULL, missing rows, and a moved conversation',async()=>{
 const folderId=randomUUID(), conversationId=randomUUID(), turnId=randomUUID(), session=randomUUID();
 let grant=false, row:undefined|{folderId:string|null}={folderId:null};
 const started:unknown[][]=[], stopped:unknown[][]=[];
 const h=await appHandlers({
  DOT_ROOT_PERMISSION:'rootGrant',
  dotOperationAllowed:(key:string)=>key==='rootGrant' && grant,
  dotMovesInFlight:{current:new Set()},
  getConversationFolderState:async(id:string)=>{assert.equal(id,conversationId); return row;},
  conversationTurnGateRef:{current:{allPaused:false,isActive:()=>false,runs:new Map(),paused:new Set(),queues:new Map()}},
  invoke:async()=>({enabled:true,session,conversationId:'*'}),
  requestConversationStop:async(...args:unknown[])=>{stopped.push(args);},
  handleSendMessage:async(text:string,_:unknown,opts:any)=>{started.push([text,opts.conversationId,opts.scoped.projectId]);opts.scoped.submitted(turnId);},
 });
 const scope={projectId:'',conversationId,session};
 await assert.rejects(h.scoped(req('root_status',scope)),/not enabled/);
 grant=true;
 assert.deepEqual(await h.scoped(req('root_status',scope)),{state:'idle',projectId:null,conversationId,turnId:null,paused:false,queued:0});
 await assert.rejects(h.scoped(req('root_send',{...scope,mode:'steer'})),/Invalid root start/);
 assert.deepEqual(await h.scoped(req('root_send',{...scope,mode:'queue',text:'fixture only'})),{state:'submitted',turnId});
 assert.deepEqual(await h.scoped(req('root_stop',{...scope,expectedTurnId:turnId})),{state:'stopped',turnId});
 row=undefined;
 await assert.rejects(h.scoped(req('root_status',scope)),/no longer belongs/);
 row={folderId};
 await assert.rejects(h.scoped(req('root_send',{...scope,mode:'queue'})),/no longer belongs/);
 assert.deepEqual(started,[['fixture only',conversationId,null]]);
 assert.deepEqual(stopped,[[conversationId,turnId]]);
});
