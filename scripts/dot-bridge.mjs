#!/usr/bin/env node
// Same-user local adapter. No network, OAuth credentials or model API calls.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const delay = ms => new Promise(r => setTimeout(r, ms));
async function read(file) { return JSON.parse(await fs.readFile(file, 'utf8')); }
export async function connect(root) {
  if (!root || !path.isAbsolute(root)) throw new Error('Use --root with the exact absolute DOT connection path shown in KDA.');
  const c = await read(path.join(root, 'connection.json'));
  if (!c.enabled || !uuid.test(c.session) || !(c.conversationId === "*" || uuid.test(c.conversationId))) throw new Error('KDA DOT connection is disabled. Pair a conversation in KDA.');
  if (!Number.isFinite(c.heartbeatMs) || Date.now() - c.heartbeatMs > 5000 || c.heartbeatMs > Date.now() + 2000) throw new Error('KDA connection is offline/stale. No command sent.');
  return c;
}
export async function receipt(root, session, id) {
  if (!uuid.test(id) || !uuid.test(session)) throw new Error('Invalid request/session id');
  try { return await read(path.join(root, session, `${id}.response.json`)); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    let claimed = false;
    try { await fs.stat(path.join(root, session, `${id}.claim.json`)); claimed = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return { id, session, ok: false, state: claimed ? 'outcome_unknown' : 'pending',
      detail: 'No final receipt. Do not repeat a mutation with a new id; inspect KDA state.' };
  }
}
export async function request(root, input, { timeoutMs = 35_000 } = {}) {
  const c = await connect(root);
  const { action, text, mode = c.conversationId === '*' ? 'queue' : 'steer' } = input;
  if (!['status', 'send', 'stop', 'rename_folder', 'rename_conversation', 'list_projects', 'list_conversations', 'set_pin', 'create_folder', 'create_conversation', 'move_folder', 'move_conversation', 'queue_list', 'queue_pause', 'queue_resume', 'queue_cancel', 'schedule_list', 'schedule_once', 'schedule_cancel', 'schedule_repeat', 'schedule_cancel_series', 'root_list', 'root_status', 'root_send', 'root_stop', 'root_rename', 'root_move'].includes(action)) throw new Error('Unsupported action');
  const scoped = c.conversationId === "*";
  const rootOperation = action.startsWith('root_');
  if (rootOperation && !scoped) throw Error('Root operation requires all-project scope.');
  const sending = action === 'send' || action === 'root_send';
  const stopping = action === 'stop' || action === 'root_stop';
  const rename = action === 'rename_folder' || action === 'rename_conversation' || action === 'root_rename';
  const projectList = action === 'list_projects';
  const list = projectList || action === 'list_conversations' || action === 'root_list';
  const pin = action === 'set_pin';
  const create = action === 'create_folder' || action === 'create_conversation';
  const move = action === 'move_folder' || action === 'move_conversation' || action === 'root_move';
  const queueList = action === 'queue_list';
  const queueWrite = ['queue_pause','queue_resume','queue_cancel'].includes(action);
  const schedList = action === 'schedule_list';
  const scheduleRepeat = action === 'schedule_repeat';
  const schedOnce = action === 'schedule_once' || scheduleRepeat;
  const schedCancel = action === 'schedule_cancel' || action === 'schedule_cancel_series';
  const readOnly = action === 'status' || action === 'root_status' || list || queueList || schedList;
  const folderOnly = action === 'rename_folder' || action === 'move_folder' || list || create;
  const { expectedName, newName, expectedPinned, pinned, page = 0, expectedParent, destination, expectedQueueId, dueAt, scheduleId, cadence, occurrenceCount } = input;
  const projectId = input.projectId ?? (projectList || rootOperation || action === 'create_folder' ? '' : null);
  const rootOrUuid = value => value === '' || (typeof value === 'string' && uuid.test(value));
  if (create && (typeof newName !== 'string' || !newName || newName.trim() !== newName ||
      Buffer.byteLength(newName) > 512 || /[\x00-\x1f\x7f-\x9f]/u.test(newName))) throw new Error('Invalid label.');
  if (move && (!rootOrUuid(destination) || (action === 'move_folder' && !rootOrUuid(expectedParent)))) throw new Error('Invalid move targets.');
  if (action === 'root_move' && !uuid.test(destination ?? '')) throw Error('Exact destination folder required.');
  if (queueWrite && (!rootOrUuid(expectedQueueId) || (action === 'queue_cancel' && expectedQueueId === ''))) throw new Error('Exact queue item required.');
  if ((schedList || list) && (!Number.isSafeInteger(page) || page < 0 || page > 1000)) throw Error('Invalid page.');
  if (schedOnce && (!Number.isSafeInteger(dueAt) || dueAt < Date.now()+1000 || dueAt > Date.now()+366*86_400_000 ||
      typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 12000)) throw Error('Invalid timed job.');
  if (scheduleRepeat) {
    const step = cadence === 'daily' ? 86_400_000 : cadence === 'weekly' ? 604_800_000 : 0;
    if (!step || !Number.isSafeInteger(occurrenceCount) || occurrenceCount < 2 || occurrenceCount > 366 ||
        dueAt+(occurrenceCount-1)*step > Date.now()+366*86_400_000) throw Error('Invalid recurrence.');
  }
  if (schedCancel && !uuid.test(scheduleId ?? '')) throw Error('Exact schedule ID required.');
  if ((create || move || queueList || queueWrite || schedList || schedOnce || schedCancel) && !scoped) throw new Error('Project operation requires all-project scope.');
  if (list && (!Number.isSafeInteger(page) || page < 0 || page > 1000)) throw new Error('Invalid page.');
  if (pin && (typeof pinned !== 'boolean' || typeof expectedPinned !== 'boolean')) throw new Error('Explicit old and new pins required.');
  if ((pin || list) && !scoped) throw new Error('Project operation requires all-project scope.');
  if (rename && !scoped) throw new Error('Rename requires all-project scope.');
  if (rename && (typeof expectedName !== 'string' || !expectedName.trim() ||
      Buffer.byteLength(expectedName) > 4096 || typeof newName !== 'string' || !newName.trim() ||
      newName.trim() !== newName || Buffer.byteLength(newName) > 512 || /[\x00-\x1f\x7f-\x9f]/u.test(newName))) throw new Error('Invalid label.');
  const conversationId = input.conversationId ?? (folderOnly ? '' : !scoped && action === 'status' ? c.conversationId : null);
  if (scoped) {
    if ((folderOnly ? conversationId !== '' : !uuid.test(conversationId ?? '')) || (projectList || rootOperation ? projectId !== '' : !(action === 'create_folder' && projectId === '') && !uuid.test(projectId ?? ''))) throw new Error('Exact project and conversation id required.');
    if (stopping && !uuid.test(input.expectedTurnId ?? '')) throw new Error('Exact active turn id required.');
    if (sending && mode !== 'queue') throw new Error('Project start does not steer an existing task.');
  } else if (conversationId !== c.conversationId) throw new Error('Explicit conversationId must match the paired conversation.');
  const id = input.id ?? (readOnly ? randomUUID() : null);
  if (!uuid.test(id ?? '')) throw new Error('Mutation requires a stable UUID request id. Reuse it on inspection; never auto-repeat with a new id.');
  if (!readOnly && input.session !== c.session) throw new Error('Explicit session must match status. Connection changed; inspect old receipt before considering new work.');
  if (sending && (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 12_000 || !['steer','queue'].includes(mode))) throw new Error('Invalid text or mode');
  const payload = { id, session: c.session, conversationId, action, ...(scoped ? { projectId, ...(stopping ? { expectedTurnId: input.expectedTurnId } : {}) } : {}), ...(sending ? { text, mode } : {}), ...(rename ? {expectedName,newName} : {}), ...(list ? {page} : {}), ...(pin ? {pinned,expectedPinned} : {}), ...(create ? {newName} : {}), ...(move ? {destination,...(action === 'move_folder' ? {expectedParent} : {})} : {}), ...(queueWrite ? {expectedQueueId} : {}), ...(schedList ? {page} : {}), ...(schedOnce ? {dueAt,text} : {}), ...(scheduleRepeat ? {cadence,occurrenceCount} : {}), ...(schedCancel ? {scheduleId} : {}) };
  const file = path.join(root, c.session, `${id}.request.json`);
  // Publish atomically using an exclusive hard link. Existing request ids cannot be overwritten.
  const temp = path.join(root, c.session, `${id}.${randomUUID()}.tmp`);
  let existing;
  try { existing = await read(file); } catch(e) { if(e.code !== 'ENOENT') throw e; }
  if (existing) {
    if (JSON.stringify({ ...existing, createdAt: undefined }) !== JSON.stringify({ ...payload, createdAt: undefined })) throw new Error('Request id already belongs to another command.');
  } else {
    await fs.writeFile(temp, JSON.stringify({ ...payload, createdAt: Date.now() }), { flag: 'wx', mode: 0o600 });
    try { await fs.link(temp, file); }
    catch(e) {
      if(e.code !== 'EEXIST') throw e;
      const other = await read(file);
      if (JSON.stringify({ ...other, createdAt: undefined }) !== JSON.stringify({ ...payload, createdAt: undefined })) throw new Error('Concurrent request id conflict.');
    }
    // The temp is our own unpublished link; never delete requests or receipts.
    finally { await fs.unlink(temp); }
  }
  const start = Date.now();
  do {
    const result = await receipt(root, c.session, id);
    if (result.ok || result.error) return { session: c.session, ...result };
    await delay(100);
  } while (Date.now() - start < timeoutMs);
  return receipt(root, c.session, id);
}
export const toolDefinitions = [
  { name: 'kda_status', description: 'Inspect ONLY the conversation paired in KDA. Distinguish latest answer from current job outcome.', inputSchema: { type:'object', properties:{}, additionalProperties:false }, annotations: { readOnlyHint:true } },
  { name: 'kda_send', description: 'Submit a user instruction to the explicitly paired KDA conversation. Requires a stable UUID requestId and session from status. Never retry with a new id after a timeout. Submitted is not completed.', inputSchema:{ type:'object', properties:{ session:{type:'string'}, conversationId:{type:'string'}, requestId:{type:'string'}, text:{type:'string',maxLength:12000}, mode:{type:'string',enum:['steer','queue'],default:'steer'} }, required:['session','conversationId','requestId','text'], additionalProperties:false }, annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true} },
  { name: 'kda_stop', description: 'Stop the explicitly paired KDA conversation and pause automatic continuation. Does not guarantee stopping detached external processes. Reuse requestId; do not auto-repeat.', inputSchema:{type:'object',properties:{session:{type:'string'},conversationId:{type:'string'},requestId:{type:'string'}},required:['session','conversationId','requestId'],additionalProperties:false}, annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true} },
  { name: 'kda_receipt', description: 'Read a prior receipt without submitting work, including after reconnect. Unknown means inspect state, not retry.', inputSchema:{type:'object',properties:{session:{type:'string'},requestId:{type:'string'}},required:['session','requestId'],additionalProperties:false},annotations:{readOnlyHint:true} },
];
export async function rpc(root, msg) {
  if (!Object.hasOwn(msg, 'id')) return null;
  const base={jsonrpc:'2.0',id:msg.id};
  if (msg.method==='initialize') return {...base,result:{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'kda-dot-bridge',version:'1.0.0'}}};
  if (msg.method==='ping') return {...base,result:{}};
  if (msg.method==='tools/list') return {...base,result:{tools:toolDefinitions}};
  if (msg.method!=='tools/call') return {...base,error:{code:-32601,message:'Method not found'}};
  try {
    const {name,arguments:a={}}=msg.params ?? {};
    let value;
    if (name==='kda_receipt') value=await receipt(root,a.session,a.requestId);
    else {
      const action={kda_status:'status',kda_send:'send',kda_stop:'stop'}[name];
      if (!action) throw new Error('Unknown tool');
      value=await request(root,{action,session:a.session,conversationId:a.conversationId,id:a.requestId,projectId:a.projectId,expectedTurnId:a.expectedTurnId,text:a.text,mode:a.mode});
    }
    return {...base,result:{content:[{type:'text',text:JSON.stringify(value)}],isError:!value.ok || value.result?.state==='failed'}};
  } catch(e) {return {...base,result:{content:[{type:'text',text:String(e.message ?? e)}],isError:true}};}
}
function cliRoot(value) { return (value === 'root' || value === 'empty') ? '' : value; }
function cliBool(value) {
  if (value === undefined) return undefined;
  if (value !== 'true' && value !== 'false') throw Error('Boolean flags require true or false.');
  return value === 'true';
}
async function main() {
  const args=process.argv.slice(2);const command=args.shift();const opts={};
  for(let i=0;i<args.length;i+=2) {if(!args[i]?.startsWith('--') || !args[i+1]) throw new Error('Expected --name value');opts[args[i].slice(2)]=args[i+1];}
  const root=opts.root;
  if(command==='mcp') {
    if(!root || !path.isAbsolute(root)) throw new Error('--root required');
    const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
    for await(const line of lines) {
      if(Buffer.byteLength(line)>25_000) continue;
      // Do not serialize tool waits: status/stop must be receivable during another call.
      void (async()=>{try {const response=await rpc(root,JSON.parse(line));if(response) process.stdout.write(JSON.stringify(response)+'\n');}catch {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');}})();
    }
    return;
  }
  if(command==='connection') { const c=await connect(root);console.log(JSON.stringify({session:c.session,scoped:c.conversationId==='*'}));return; }
  if(command==='receipt') {console.log(JSON.stringify(await receipt(root,opts.session,opts.id)));return;}
  const text=opts['text-file'] ? await fs.readFile(opts['text-file'],'utf8') : opts.text;
  const value=await request(root,{action:command,session:opts.session,conversationId:opts.conversation,projectId:opts.project,expectedTurnId:opts.turn,id:opts.id,text,mode:opts.mode,expectedName:opts['expected-name'],newName:opts['new-name'],page:opts.page === undefined ? undefined : Number(opts.page),pinned:cliBool(opts.pinned),expectedPinned:cliBool(opts['expected-pinned']),expectedParent:cliRoot(opts['expected-parent']),destination:cliRoot(opts.destination),expectedQueueId:cliRoot(opts['expected-queue']),dueAt:opts['due-at'] === undefined ? undefined : Number(opts['due-at']),scheduleId:opts['schedule-id'],cadence:opts.cadence,occurrenceCount:opts.count === undefined ? undefined : Number(opts.count)});
  console.log(JSON.stringify(value));if(!value.ok || value.result?.state==='failed') process.exitCode=2;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(e=>{console.error(e.message ?? e);process.exitCode=1;});
}
