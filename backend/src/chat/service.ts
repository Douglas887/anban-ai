import {clearToolPreviews} from '../tools/invalidate';
import type {ToolCards} from '../tools/cards';
import {CareService} from '../notifications/care';
import {FeedbackService} from '../feedback/service';
import {MemoryService} from '../memory/service';
import {Prisma,PrismaClient} from '@prisma/client';
import Redis from 'ioredis';
import {createHash,randomUUID} from 'node:crypto';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {ChatAccess,Tx,json,missing,changed} from './access';
import {PostInput,EditInput} from './schemas';
import {GenerationRunner,ChatProvider} from './generation';
import {Block,outputText} from './protocol';
import {Actor} from '../calendar/access';
import {Interval} from '@nestjs/schedule';
type MessageRow=Prisma.messagesGetPayload<{include:{attachments:true}}>;
// Stable across retries of the same selected answer. Keep separate statements distinct.
function suggestionKey(message:string,version:number,entry:{category:string;content:string;valid_until?:string}){
 const bytes=createHash('sha256').update(JSON.stringify([message,version,entry.category,entry.content,entry.valid_until])).digest();
 bytes[6]=(bytes[6]&15)|0x80;
 bytes[8]=(bytes[8]&63)|0x80;
 return bytes.subarray(0,16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/,'$1-$2-$3-$4-');
}
const terminalStates=['completed','failed','cancelled'];
export class ChatService{
 private toolSweepCursor?:string;
 toolCards?:ToolCards;
 memoryJobs?:Pick<import('../ai/jobs').AiJobs,'extract'|'conflicts'>;
 // The generation is already complete. Optional suggestions must never change its terminal state.
 async suggestMemories(user:string,id:string,signal:AbortSignal){
  const jobs=this.memoryJobs,memory=this.memory;
  if(!jobs||!memory)return 'disabled';
  const source=await this.access.user(user,async tx=>{
   const task=await this.rawTask(tx,user,id);
   if(task.state!=='completed'||!task.result?.is_selected||!task.input.body?.trim()||
      task.memory_version===null||await tx.message_attachments.count({where:{message_id:task.input.id}})||
      await tx.message_actions.count({where:{message_id:task.result.id}}))return;
   await this.verifyTask(tx,user,task);
   const snapshot=await memory.snapshot(tx,user);
   if(snapshot.version!==task.memory_version)return;
   return {actor:{id:user,version:task.requested_auth_version,sessionId:task.requested_session_id},
    timezone:(await tx.user_settings.findUnique({where:{user_id:user}}))?.timezone??'Asia/Shanghai',
    text:task.input.body,result:task.result.id,source_version:task.result.version,snapshot};
  });
  if(!source)return 'ineligible_source';
  signal.throwIfAborted();
  const {actor,timezone,text,result,source_version,snapshot}=source;
  const entries=await jobs.extract(user,timezone,text,snapshot.memories,signal);
  if(!entries.length)return 'no_candidate_or_known';
  let pending=false;
  for(const entry of entries){
   signal.throwIfAborted();
   await this.access.user(user,async tx=>{
    const current=await this.rawTask(tx,user,id);
    if(!current.result?.is_selected||current.result.version!==source_version)return changed();
    await this.verifyTask(tx,user,current);
   });
   const matches=await jobs.conflicts(user,timezone,entry,snapshot.memories,signal);
   // A single conflict can be presented by API07. Never pick an arbitrary target.
   signal.throwIfAborted();
   if(matches.length>1)continue;
   await memory.proposeForMessage(actor,result,{
    proposal_key:suggestionKey(result,source_version,entry),source_version,entry,...matches[0]
   },snapshot);
   pending=true;
  }
  return pending?'pending':'multiple_conflicts';
 }
 toolScopeGuard?: (tx:Tx,user:string,task:Awaited<ReturnType<ChatService["rawTask"]>>)=>Promise<unknown>;
 readonly access:ChatAccess;
 readonly runner:GenerationRunner;
 constructor(readonly db:PrismaClient,auth:AuthService,readonly redis:Redis,provider?:ChatProvider,readonly clock=()=>new Date(),readonly imageAccess?:(actor:Actor,id:string)=>Promise<{url:string;expires_at:string}>,readonly memory?:MemoryService,readonly feedback?:FeedbackService,readonly care?:CareService){this.access=new ChatAccess(db,auth);this.runner=new GenerationRunner(this,provider);}
 async list(token:string,q:{cursor?:string;limit:number}){
  const actor=await this.access.auth.authorize(token);await this.access.user(actor.id,async tx=>{
   await tx.conversations.upsert({where:{main_owner_id:actor.id},create:{id:randomUUID(),user_id:actor.id,main_owner_id:actor.id,kind:'main'},update:{}});
  },actor);
  return this.access.read(token,async(tx,user)=>{
   const rows=await tx.conversations.findMany({where:{user_id:user,deleted_at:null},orderBy:{id:'asc'},take:q.limit+1,...(q.cursor?{cursor:{id:await this.cursor(tx,user,q.cursor)},skip:1}:{})});
   return {items:rows.slice(0,q.limit).map(this.topic),has_more:rows.length>q.limit,...(rows.length>q.limit?{next_cursor:rows[q.limit-1].id}:{})};
  });
 }
 private async cursor(tx:Tx,user:string,id:string){if(!await tx.conversations.findFirst({where:{id,user_id:user,deleted_at:null}}))return missing();return id;}
 topic(r:{id:string;kind:string;title:string|null;version:number}){return {id:r.id,kind:r.kind,...(r.title!==null?{title:r.title}:{}),version:r.version};}
 async own(tx:Tx,user:string,id:string){const row=await tx.conversations.findFirst({where:{id,user_id:user,deleted_at:null}});return row??missing();}
 async rename(token:string,id:string,input:{title:string;version:number},key:string){return this.access.mutate(token,'chat.rename',key,{id,...input},async(tx,user)=>{const row=await this.own(tx,user,id);if(row.kind==='main')throw new ApiError(409,15005,'主对话不能重命名');if(row.version!==input.version)return changed();const updated=await tx.conversations.update({where:{id},data:{title:input.title,version:{increment:1}}});return {conversation_id:id,data:this.topic(updated)};});}
 create(token:string,input:{title:string},key:string){return this.access.mutate(token,'chat.create',key,input,async(tx,user)=>{if(await tx.conversations.count({where:{user_id:user,kind:'topic',deleted_at:null}})>=100)throw new ApiError(422,15006,'主题数量超过上限');const row=await tx.conversations.create({data:{id:randomUUID(),user_id:user,kind:'topic',title:input.title}});return {data:this.topic(row),conversation_id:row.id};});}
 private checkVersion(actual:number,expected:number){if(actual!==expected||actual>=2147483647)return changed();}
 messageView(r:MessageRow){return {id:r.id,...(r.read_at?{read_at:r.read_at.toISOString()}:{}),seq:r.seq,sender:r.sender,status:r.status,...(r.body!==null?{text:r.body}:{}),...(r.blocks?{blocks:r.blocks}:{}),...(r.attachments.length?{file_ids:[...r.attachments].sort((a,b)=>a.position-b.position).map(a=>a.file_id)}:{}),...(r.parent_message_id?{parent_message_id:r.parent_message_id,version_no:r.version_no,is_selected:r.is_selected}:{}),version:r.version};}
 async ownMessage(tx:Tx,user:string,id:string){const row=await tx.messages.findFirst({where:{id,deleted_at:null,conversation:{user_id:user,deleted_at:null}},include:{attachments:true}});return row??missing();}
 async rawTask(tx:Tx,user:string,id:string){const task=await tx.ai_generation_tasks.findFirst({where:{id,conversation:{user_id:user,deleted_at:null},input:{deleted_at:null}},include:{conversation:true,input:true,result:{include:{attachments:true}}}});if(!task||task.input.version!==task.input_version||!task.result||task.result.deleted_at)return missing();return task;}
 async careRefsValid(tx:Tx,user:string,refs:unknown,receipt?:{memory_version?:number;care_settings_digest?:string;schedule_count?:number}){if(refs===null||refs===undefined)return true;if(!Array.isArray(refs))return false;if(!refs.length)return true;return !!this.care&&await this.care.verifyRefs(tx,user,refs,receipt);}
 async verifyTask(tx:Tx,user:string,task:Awaited<ReturnType<ChatService['rawTask']>>,memoryVersion?:number,receipt?:{memory_version?:number;care_settings_digest?:string;schedule_count?:number}){
  await this.access.verify(tx,{id:user,version:task.requested_auth_version,sessionId:task.requested_session_id});
  await this.toolScopeGuard?.(tx,user,task);
  if(!await this.careRefsValid(tx,user,task.care_refs,receipt))return changed();
  if(this.feedback&&task.feedback_version!==null&&task.feedback_enabled!==null)await this.feedback.verify(tx,user,task.feedback_version,task.feedback_enabled);
  if(this.memory&&task.memory_version!==null)await this.memory.verifyGeneration(tx,user,memoryVersion??task.memory_version,task.memory_valid_until);
  if(task.conversation.content_epoch!==task.conversation_epoch||task.input.version!==task.input_version||task.input.deleted_at||task.conversation.deleted_at)return changed();
 }
 async aiAuthority(id:string,attempt:number){
  const owner=await this.db.ai_generation_tasks.findUnique({where:{id},select:{conversation:{select:{user_id:true}}}});if(!owner)return missing();
  const user=owner.conversation.user_id;
  return this.access.user(user,async tx=>{
   const task=await this.rawTask(tx,user,id);
   if(task.state!=='running'||!Number.isSafeInteger(attempt)||attempt<=0||task.attempt!==attempt||!task.lease_until||+task.lease_until<=Date.now())return changed();
   await this.verifyTask(tx,user,task);
   const session=await tx.user_sessions.findUniqueOrThrow({where:{id:task.requested_session_id}});
   const expires_at=Math.min(Date.now()+120000,+session.expires_at,+session.absolute_expires_at,+task.lease_until);
   if(expires_at<=Date.now())return changed();
   return {sub:user,task_id:task.id,grant_version:task.attempt,expires_at};
  });
 }
 async taskView(tx:Tx,user:string,id:string){const t=await this.rawTask(tx,user,id);return {id:t.id,message_id:t.input_message_id,state:t.state,last_event_id:t.last_event_id,...(t.error_code?{error_code:t.error_code}:{}),...(t.result?{result:this.messageView(t.result)}:{})};}
 task(token:string,id:string){return this.access.read(token,(tx,user)=>this.taskView(tx,user,id));}
 async attachments(tx:Tx,user:string,ids:string[]){
  if(ids.length>10||new Set(ids).size!==ids.length)throw new ApiError(413,15002,'附件数量超过限制');if(!ids.length)return;
  const rows=await tx.files.findMany({where:{id:{in:ids},user_id:user,purpose:'chat',status:'ready',mime:{in:['image/jpeg','image/png','image/webp']},OR:[{expires_at:null},{expires_at:{gt:this.clock()}}]}});
  if(rows.length!==ids.length)throw new ApiError(400,90001,'图片不可用或不属于本人');if(rows.some(f=>f.size_bytes<=0n||f.size_bytes>10485760n)||rows.reduce((n,f)=>n+f.size_bytes,0n)>41943040n)throw new ApiError(413,15002,'附件大小超出限制');
 }
 messages(token:string,id:string,q:{cursor?:string;limit:number}){return this.access.read(token,async(tx,user)=>{
  await this.own(tx,user,id);let seq:number|undefined;
  if(q.cursor){const c=await this.ownMessage(tx,user,q.cursor);if(c.conversation_id!==id)return missing();seq=c.seq;}
  const rows=await tx.messages.findMany({where:{conversation_id:id,deleted_at:null,...(seq!==undefined?{seq:{lt:seq}}:{})},orderBy:{seq:'desc'},take:q.limit+1,include:{attachments:true}});
  return {items:rows.slice(0,q.limit).map(r=>this.messageView(r)),has_more:rows.length>q.limit,...(rows.length>q.limit?{next_cursor:rows[q.limit-1].id}:{})};
 });}
 async emit(tx:Tx,id:string,kind:string,payload:unknown){
  const task=await tx.ai_generation_tasks.update({where:{id},data:{last_event_id:{increment:1}}});
  await tx.generation_events.create({data:{task_id:id,seq:task.last_event_id,kind,payload:json(payload),expires_at:new Date(Date.now()+86400000)}});
 }
 async finish(tx:Tx,user:string,id:string,state:'completed'|'cancelled'|'failed',code?:number,blocks?:Block[]){
  const task=await tx.ai_generation_tasks.findUniqueOrThrow({where:{id},include:{result:true}});if(terminalStates.includes(task.state))return;
  if(!task.result)return changed();
  if(state==='completed'){
   await this.invalidateAnswerPreviews(tx,user,task.input_message_id,id);
   await tx.messages.updateMany({where:{parent_message_id:task.input_message_id,is_selected:true},data:{is_selected:false,selected_parent_id:null}});
   await tx.messages.update({where:{id:task.result.id},data:{body:outputText(blocks??[]),blocks:json(blocks??[]),status:'completed',is_selected:true,selected_parent_id:task.input_message_id,version:{increment:1}}});
  }else{
   const pending=await tx.ai_tool_previews.findMany({where:{grant:{task_id:id},status:'pending'},select:{id:true}});await clearToolPreviews(tx,user,pending.map(p=>p.id));
   await tx.messages.update({where:{id:task.result.id},data:{status:'interrupted',version:{increment:1}}});
   await tx.message_actions.updateMany({where:{message_id:task.result.id,status:'pending'},data:{status:'invalid',payload:json({}),version:{increment:1}}});
  }
  await tx.ai_generation_tasks.update({where:{id},data:{state,finished_at:this.clock(),lease_until:null,error_code:code??null}});
  await this.emit(tx,id,state==='completed'?'done':state==='cancelled'?'cancelled':'error',state==='failed'?{code:code??20001,message:'生成未完成，请查询任务或稍后重新生成',request_id:randomUUID(),retryable:[20001,20002,20004].includes(code??20001)}:{generation_id:id,...(state==='completed'?{message_id:task.result.id}:{})});
 }
 async invalidateAnswerPreviews(tx:Tx,user:string,prompt:string,except?:string){const rows=await tx.ai_tool_previews.findMany({where:{user_id:user,status:'pending',grant:{task:{input_message_id:prompt,...(except?{id:{not:except}}:{})}}},select:{id:true}});await clearToolPreviews(tx,user,rows.map(r=>r.id));}
 private async newTask(tx:Tx,user:string,conversation:string,prompt:string,actor:Actor){
  await this.invalidateAnswerPreviews(tx,user,prompt);
  const conv=await this.own(tx,user,conversation),input=await this.ownMessage(tx,user,prompt);
  if(await tx.ai_generation_tasks.count({where:{state:{in:['queued','running']},conversation:{user_id:user}}})>=20)throw new ApiError(429,90007,'待处理任务过多');
  const count=await tx.messages.count({where:{conversation_id:conversation,deleted_at:null}});if(count>=10000)throw new ApiError(422,15006,'会话消息数量超过上限');
  const maximum=await tx.messages.aggregate({where:{parent_message_id:prompt},_max:{version_no:true}}),id=randomUUID(),seq=conv.next_seq;
  await tx.ai_generation_tasks.create({data:{id,conversation_id:conversation,input_message_id:prompt,input_version:input.version,conversation_epoch:conv.content_epoch,requested_session_id:actor.sessionId,requested_auth_version:actor.version}});
  await tx.messages.create({data:{id:randomUUID(),conversation_id:conversation,seq,sender:'assistant',status:'generating',parent_message_id:prompt,version_no:(maximum._max.version_no??0)+1,generation_task_id:id,request_key:id,blocks:json([])}});
  await tx.conversations.update({where:{id:conversation},data:{next_seq:{increment:1},version:{increment:1}}});return this.taskView(tx,user,id);
 }
 private async submit(token:string,operation:string,key:string,input:unknown,fn:(tx:Tx,user:string,actor:Actor)=>Promise<{data:any;conversation_id:string}>){
  const actor=await this.access.auth.authorize(token),result=await this.access.mutate(token,operation,key,input,(tx,user)=>fn(tx,user,actor)) as any;
  // Replays revalidate resource visibility and state; old responses never restart a terminal task.
  await this.task(token,result.id);if(result.state==='queued')await this.runner.enqueue(result.id);return result;
 }
 post(token:string,id:string,input:PostInput,key:string){return this.submit(token,'chat.post',key,{id,...input},async(tx,user,actor)=>{
  const conv=await this.own(tx,user,id);await this.attachments(tx,user,input.file_ids??[]);
  if(input.mode==='interrupt')await this.cancelTasks(tx,user,id);
  const prompt=randomUUID();await tx.messages.create({data:{id:prompt,conversation_id:id,seq:conv.next_seq,sender:'user',body:input.text,status:'completed',request_key:key}});
  await tx.conversations.update({where:{id},data:{next_seq:{increment:1}}});
  if(input.file_ids?.length)await tx.message_attachments.createMany({data:input.file_ids.map((file_id,position)=>({message_id:prompt,file_id,position}))});
  return {conversation_id:id,data:await this.newTask(tx,user,id,prompt,actor)};
 });}
 private async cancelTasks(tx:Tx,user:string,conversation:string,prompt?:string){
  const tasks=await tx.ai_generation_tasks.findMany({where:{conversation_id:conversation,...(prompt?{input_message_id:prompt}:{}),state:{in:['queued','running']}}});
  for(const task of tasks)await this.finish(tx,user,task.id,'cancelled');
 }
 private async erase(tx:Tx,user:string,conversation:string,ids?:string[]){
  const previews=await tx.ai_tool_previews.findMany({where:{user_id:user,status:'pending',grant:{task:{conversation_id:conversation,...(ids?{OR:[{result:{id:{in:ids}}},{input_message_id:{in:ids}}]}:{})}}},select:{id:true}});await clearToolPreviews(tx,user,previews.map(p=>p.id));
  await this.memory?.invalidateMessages(tx,user,conversation,ids);
  const where={conversation_id:conversation,...(ids?{id:{in:ids}}:{})};
  await tx.message_attachments.deleteMany({where:{message:where}});
  await tx.message_actions.updateMany({where:{message:where},data:{status:'invalid',payload:json({}),version:{increment:1}}});
  await tx.generation_events.deleteMany({where:{task:{conversation_id:conversation,...(ids?{result:{id:{in:ids}}}:{})}}});
  await tx.messages.updateMany({where,data:{body:null,blocks:Prisma.DbNull,is_selected:false,selected_parent_id:null,deleted_at:this.clock()}});
  await tx.conversation_summaries.deleteMany({where:{conversation_id:conversation}});await this.access.tombstone(tx,user,conversation);
 }
 edit(token:string,id:string,input:EditInput,key:string){return this.submit(token,'chat.edit',key,{id,...input},async(tx,user,actor)=>{
  const message=await this.ownMessage(tx,user,id);this.checkVersion(message.version,input.version);if(message.sender!=='user')return changed();
  const latest=await tx.messages.findFirst({where:{conversation_id:message.conversation_id,sender:'user',deleted_at:null},orderBy:{seq:'desc'}});if(latest?.id!==id)return changed();
  const body=input.text??message.body,ids=input.file_ids??message.attachments.map(a=>a.file_id);if(!body&&!ids.length)throw new ApiError(400,90001,'消息不能同时没有文字和附件');await this.attachments(tx,user,ids);
  await this.cancelTasks(tx,user,message.conversation_id,id);
  const answers=await tx.messages.findMany({where:{parent_message_id:id},select:{id:true}});await this.erase(tx,user,message.conversation_id,answers.map(a=>a.id));
  await tx.message_attachments.deleteMany({where:{message_id:id}});if(ids.length)await tx.message_attachments.createMany({data:ids.map((file_id,position)=>({message_id:id,file_id,position}))});
  await tx.messages.update({where:{id},data:{body,version:{increment:1}}});return {conversation_id:message.conversation_id,data:await this.newTask(tx,user,message.conversation_id,id,actor)};
 });}
 regenerate(token:string,id:string,key:string){return this.submit(token,'chat.regenerate',key,{id},async(tx,user,actor)=>{
  const message=await this.ownMessage(tx,user,id),prompt=message.sender==='user'?message.id:message.parent_message_id;if(!prompt)return changed();
  if(await tx.ai_generation_tasks.count({where:{input_message_id:prompt,state:{in:['queued','running']}}}))throw new ApiError(409,15005,'该提问已有生成任务');
  return {conversation_id:message.conversation_id,data:await this.newTask(tx,user,message.conversation_id,prompt,actor)};
 });}
 select(token:string,id:string,expected:number,key:string){return this.access.mutate(token,'chat.select',key,{id,expected},async(tx,user)=>{
  const message=await this.ownMessage(tx,user,id);this.checkVersion(message.version,expected);
  if(message.sender!=='assistant'||message.status!=='completed'||!message.parent_message_id||!message.generation_task_id)return changed();
  const task=await this.rawTask(tx,user,message.generation_task_id);if(task.state!=='completed')return changed();
  await this.invalidateAnswerPreviews(tx,user,message.parent_message_id,task.id);
  await tx.messages.updateMany({where:{parent_message_id:message.parent_message_id,is_selected:true},data:{is_selected:false,selected_parent_id:null}});
  const updated=await tx.messages.update({where:{id},data:{is_selected:true,selected_parent_id:message.parent_message_id,version:{increment:1}},include:{attachments:true}});await tx.conversation_summaries.deleteMany({where:{conversation_id:message.conversation_id}});
  return {conversation_id:message.conversation_id,data:this.messageView(updated)};
 });}
 cancel(token:string,id:string,key:string){return this.access.mutate(token,'chat.cancel',key,{id},async(tx,user)=>{const task=await this.rawTask(tx,user,id);if(!terminalStates.includes(task.state))await this.finish(tx,user,id,'cancelled');return {conversation_id:task.conversation_id,data:await this.taskView(tx,user,id)};});}
 clear(token:string,id:string,expected:number,key:string,remove=false){return this.access.mutate(token,remove?'chat.delete':'chat.clear',key,{id,expected},async(tx,user)=>{
  const conv=await this.own(tx,user,id);this.checkVersion(conv.version,expected);if(remove&&conv.kind==='main')throw new ApiError(409,15005,'主对话可清空，不能删除');
  await this.cancelTasks(tx,user,id);await this.erase(tx,user,id);await tx.conversations.update({where:{id},data:{version:{increment:1},content_epoch:{increment:1},...(remove?{deleted_at:this.clock()}:{} )}});return {conversation_id:id,data:{changed:true}};
 });}
 deleteMessage(token:string,id:string,expected:number,key:string){return this.access.mutate(token,'chat.message.delete',key,{id,expected},async(tx,user)=>{
  const message=await this.ownMessage(tx,user,id);this.checkVersion(message.version,expected);
  await this.cancelTasks(tx,user,message.conversation_id);
  const ids=[id];if(message.sender==='user'){ids.push(...(await tx.messages.findMany({where:{parent_message_id:id},select:{id:true}})).map(m=>m.id));}
  else if(message.generation_task_id)await this.finish(tx,user,message.generation_task_id,'cancelled');
  await this.erase(tx,user,message.conversation_id,ids);await tx.conversations.update({where:{id:message.conversation_id},data:{version:{increment:1},content_epoch:{increment:1}}});return {conversation_id:message.conversation_id,data:{changed:true}};
 });}
 action(token:string,id:string,input:{version:number;selected_fields?:string[]},key:string,confirm:boolean){return this.access.mutate(token,confirm?'chat.action.confirm':'chat.action.reject',key,{id,input},async(tx,user)=>{
  const action=await tx.message_actions.findFirst({where:{id,message:{deleted_at:null,conversation:{user_id:user,deleted_at:null}}},include:{message:true}});if(!action)return missing();this.checkVersion(action.version,input.version);
  if(action.status!=='pending'||action.expires_at&&+action.expires_at<=+this.clock()||action.message.status!=='completed'||!action.message.generation_task_id)throw new ApiError(409,15001,'操作卡已失效');
  await this.rawTask(tx,user,action.message.generation_task_id);
  if(action.preview_id&&this.toolCards)return this.toolCards.action(tx,user,id,input,confirm);
  if(confirm)throw new ApiError(503,20001,'受控预览与业务执行器尚未接入');
  await tx.message_actions.update({where:{id},data:{status:'rejected',payload:json({}),version:{increment:1}}});return {conversation_id:action.message.conversation_id,data:{changed:true}};
 },async(tx,user,replay)=>{if(this.toolCards){const a=await tx.message_actions.findUnique({where:{id}});if(a?.preview_id)await this.toolCards.guard(tx,user,id,replay);}});}
 streamBatch(token:string,id:string,last:number){return this.access.read(token,async(tx,user)=>{
  const task=await this.rawTask(tx,user,id);if(last>task.last_event_id)throw new ApiError(400,90001,'事件游标超出任务范围');
  const rows=await tx.generation_events.findMany({where:{task_id:id,seq:{gt:last},expires_at:{gt:new Date()}},orderBy:{seq:'asc'},take:200});
  if(last<task.last_event_id&&(!rows.length||rows[0].seq!==last+1))throw new ApiError(410,15003,'事件重放窗口已过，请查询任务');
  return {events:rows.map(e=>({id:e.seq,event:e.kind,data:e.payload})),terminal:terminalStates.includes(task.state),last_event_id:task.last_event_id};
 });}
 @Interval(15000) async recover(){const rows=await this.db.ai_tool_previews.findMany({where:{status:'pending',...(this.toolSweepCursor?{id:{gt:this.toolSweepCursor}}:{})},orderBy:{id:'asc'},select:{id:true,user_id:true},take:100});this.toolSweepCursor=rows.length===100?rows[rows.length-1].id:undefined;for(const row of rows)await this.access.user(row.user_id,async tx=>{const p=await tx.ai_tool_previews.findUnique({where:{id:row.id},include:{grant:true}});if(!p||p.status!=='pending')return;try{if(+p.expires_at<=Date.now()||p.grant.revoked_at)throw Error();const t=await this.rawTask(tx,row.user_id,p.grant.task_id);await this.verifyTask(tx,row.user_id,t);}catch{await clearToolPreviews(tx,row.user_id,[row.id]);}});return this.runner.recover();}
 onModuleDestroy(){return this.runner.close();}
}
