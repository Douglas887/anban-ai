import {PendingActivities} from '../activity/chat-cards';
import {MemoryView} from '../memory/service';
import {Queue,Worker,Job,DelayedError} from 'bullmq';
import {randomUUID} from 'node:crypto';
import {ApiError} from '../auth/store';
import {ChatService} from './service';
import {applyEvent,emptyOutput,Block,outputText} from './protocol';
import {json} from './access';
export type ChatContext={prior?:{seq:number;role:string;text:string}[];attempt?:number;feedback?:unknown[];memories?:MemoryView[];task_id:string;now:string;timezone:string;history:{role:string;text:string}[];input:{role:'user';text:string};images?:{url:string;expires_at:string}[]};
export interface ChatProvider{summaries?:boolean;images?:boolean;generate(context:ChatContext,signal:AbortSignal):AsyncIterable<unknown>;}
export class GenerationRunner{
 readonly queue:Queue;private worker:Worker;private closing=false;private active=new Map<string,AbortController>();private shutdown?:Promise<void>;
 constructor(private chat:ChatService,private provider?:ChatProvider){
  const o=chat.redis.options,connection={host:o.host,port:o.port,username:o.username,password:o.password,db:o.db,tls:o.tls};
  this.queue=new Queue('anban-chat',{connection:{...connection,maxRetriesPerRequest:1,commandTimeout:3000}});this.queue.on('error',()=>{});
  this.worker=new Worker('anban-chat',(job,token)=>this.process(job.data.id,job,token),{connection:{...connection,maxRetriesPerRequest:null},concurrency:4});this.worker.on('error',()=>{});
 }
 async enqueue(id:string){if(this.closing)return;try{if(!await this.queue.getJob(id))await this.queue.add('generate',{id},{jobId:id,attempts:1,removeOnComplete:{age:86400},removeOnFail:{age:86400}});}catch{}}
 abort(id:string){this.active.get(id)?.abort();}
 private async next(iterator:AsyncIterator<unknown>,signal:AbortSignal,deadline:number){
  let timer:ReturnType<typeof setTimeout>|undefined,abort:()=>void=()=>{};
  try{return await Promise.race([iterator.next(),new Promise<never>((_,reject)=>{
   abort=()=>reject(new ApiError(409,20002,'生成已终止'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)return abort();
   timer=setTimeout(()=>reject(new ApiError(504,20004,'生成超时')),Math.max(1,deadline-Date.now()));
  })]);}finally{if(timer)clearTimeout(timer);signal.removeEventListener('abort',abort);}
 }
 private checkLease(user:string,id:string,attempt:number,controller:AbortController){
  return this.chat.access.user(user,async tx=>{
    const task=await this.chat.rawTask(tx,user,id);
    // A queued heartbeat can acquire the lock after finish and clearInterval.
    if(task.state==='completed'&&task.attempt===attempt)return;
    if(task.state!=='running'||task.attempt!==attempt){controller.abort();return;}
    await this.chat.verifyTask(tx,user,task);
   });
 }
 async process(id:string,job?:Job,lockToken?:string){
  const db=this.chat.db,initial=await db.ai_generation_tasks.findUnique({where:{id},include:{conversation:true}});if(!initial||initial.state!=='queued')return;
  const user=initial.conversation.user_id;let attempt=0;const controller=new AbortController();let heartbeat:ReturnType<typeof setInterval>|undefined;let heartbeatError:unknown;
  try{
   const claim=await this.chat.access.user(user,async tx=>{
    const task=await this.chat.rawTask(tx,user,id);if(task.state!=='queued')return;
    const earlier=await tx.ai_generation_tasks.findFirst({where:{conversation_id:task.conversation_id,state:{in:['queued','running']}},orderBy:{result:{seq:'asc'}}});
    if(earlier?.id!==id)return;
    await this.chat.verifyTask(tx,user,task);
    const memory=await this.chat.memory?.snapshot(tx,user);
    const feedback=await this.chat.feedback?.snapshot(tx,user);
    const memoryUser=(memory||feedback)?await tx.users.findUniqueOrThrow({where:{id:user}}):undefined;
    const cutoff=[memoryUser?.memory_forget_before,memoryUser?.feedback_forget_before].filter((d):d is Date=>!!d).sort((a,b)=>+b-+a)[0];
    const next=task.attempt+1;await tx.ai_generation_tasks.update({where:{id},data:{...(feedback?{feedback_version:feedback.version,feedback_enabled:feedback.enabled}:{}),...(memory?{memory_version:memory.version,memory_valid_until:memory.valid_until}:{}),state:'running',attempt:next,lease_until:new Date(Date.now()+130000)}});
    await this.chat.emit(tx,id,'start',{generation_id:id});
    const prompts=await tx.messages.findMany({where:{conversation_id:task.conversation_id,deleted_at:null,...(cutoff?{created_at:{gt:cutoff}}:{}),sender:'user',seq:{lt:task.input.seq}},orderBy:{seq:'desc'},take:this.provider?.summaries?30:15});
    const answers=await tx.messages.findMany({where:{parent_message_id:{in:prompts.map(p=>p.id)},is_selected:true,status:'completed',deleted_at:null},include:{generation:true}});
    const historyRows:{seq:number;role:string;text:string;refs:string[]}[]=[];
    for(const p of prompts){historyRows.push({seq:p.seq,role:'user',text:p.body??'',refs:[]});const answer=answers.find(a=>a.parent_message_id===p.id&&(!memory||a.generation?.memory_version===memory.version)&&(!feedback||a.generation?.feedback_version===feedback.version));if(answer&&await this.chat.careRefsValid(tx,user,answer.generation?.care_refs))historyRows.push({seq:answer.seq,role:'assistant',text:answer.body??'',refs:(answer.generation?.care_refs as string[]|null)??[]});}
    if(this.chat.care){for(const m of await tx.messages.findMany({where:{conversation_id:task.conversation_id,kind:'care',status:'completed',deleted_at:null,seq:{lt:task.input.seq},...(cutoff?{created_at:{gt:cutoff}}:{})},include:{notifications:true},orderBy:{seq:'desc'},take:15})){const ref=m.notifications[0]?.care_task_id;if(ref&&await this.chat.care.verifyDelivery(tx,user,ref))historyRows.push({seq:m.seq,role:'assistant',text:m.body??'',refs:[ref]});}}
    const bounded=historyRows.sort((a,b)=>a.seq-b.seq).slice(this.provider?.summaries?-60:-30),careRefs=[...new Set(bounded.flatMap(r=>r.refs))];
    await tx.ai_generation_tasks.update({where:{id},data:{care_refs:json(careRefs)}});
    // Older turns obey the same cutoff, owner, version and care checks. Never persist summaries.
    const prior=bounded.slice(0,-30).map(({seq,role,text})=>({seq,role,text}));
    const history=bounded.slice(-30).map(({role,text})=>({role,text}));
    const attachments=await tx.message_attachments.findMany({where:{message_id:task.input.id},orderBy:{position:'asc'}});await this.chat.attachments(tx,user,attachments.map(a=>a.file_id));
    const settings=await tx.user_settings.findUnique({where:{user_id:user}});
    return {attempt:next,actor:{id:user,version:task.requested_auth_version,sessionId:task.requested_session_id},fileIds:attachments.map(a=>a.file_id),context:{attempt:next,...(prior.length?{prior}:{}),...(feedback?{feedback:feedback.records}:{}),...(memory?{memories:memory.memories}:{}),task_id:id,now:this.chat.clock().toISOString(),timezone:settings?.timezone??'Asia/Shanghai',history,input:{role:'user' as const,text:task.input.body??''}}};
   });
   if(!claim){if(job&&lockToken){await job.moveToDelayed(Date.now()+100,lockToken);throw new DelayedError();}return;}attempt=claim.attempt;this.active.set(id,controller);
   let checking=false;heartbeat=setInterval(()=>{if(checking)return;checking=true;void this.checkLease(user,id,attempt,controller).catch(error=>{heartbeatError=error;controller.abort();}).finally(()=>checking=false);},1000);heartbeat.unref();
   if(!this.provider)throw new ApiError(503,20001,'AI服务尚未接入');
   if(claim.fileIds.length){if(!this.provider.images||!this.chat.imageAccess)throw new ApiError(503,20001,'图片理解能力尚未接入');Object.assign(claim.context,{images:await Promise.all(claim.fileIds.map(id=>this.chat.imageAccess!(claim.actor,id)))});}
   const activities=new PendingActivities();
   const iterator=this.provider.generate(claim.context,controller.signal)[Symbol.asyncIterator](),output=emptyOutput(),deadline=Date.now()+120000;let done=false;const toolCalls=new Map<string,{name:string;ended:boolean}>();
   while(!done){
    const next=await this.next(iterator,controller.signal,deadline);if(next.done)throw new ApiError(502,20002,'生成流提前结束');
    const raw = next.value as any;
    const event = await this.chat.access.user(user, async (tx) => {
        const task = await this.chat.rawTask(tx, user, id);
        if (task.state !== 'running' || task.attempt !== attempt)
            throw new ApiError(409, 20002, '生成已终止');
        await this.chat.verifyTask(tx, user, task);
        if (raw?.type === 'tool_start' || raw?.type === 'tool_end') {
            const g = await tx.ai_tool_grants.findUnique({ where: { task_id_attempt: { task_id: id, attempt } } });
            if (!g || g.revoked_at || !Array.isArray(g.tools) || !g.tools.includes(raw.tool_name) || typeof raw.call_id !== 'string' || !raw.call_id.length || raw.call_id.length > 128 || Object.keys(raw).some(k => !['type', 'call_id', 'tool_name', 'ok'].includes(k)))
                throw new ApiError(422, 20003, '无效工具进度');
            const seen = toolCalls.get(raw.call_id);
            if (raw.type === 'tool_start') {
                if (seen || toolCalls.size >= 100)
                    throw new ApiError(422, 20003, '重复工具进度');
                toolCalls.set(raw.call_id, { name: raw.tool_name, ended: false });
            }
            else {
                if (!seen || seen.ended || seen.name !== raw.tool_name || typeof raw.ok !== 'boolean')
                    throw new ApiError(422, 20003, '未配对工具进度');
                seen.ended = true;
                if (raw.ok && !await tx.ai_tool_calls.findFirst({ where: { grant_id: g.id, call_id: raw.call_id, tool_name: raw.tool_name } }))
                    throw new ApiError(422, 20003, '工具调用未完成');
            }
            if (output.count >= 2000)
                throw new ApiError(422, 20003, '事件超限');
            const payload = { call_id: raw.call_id, tool_name: raw.tool_name, ...(raw.type === 'tool_end' ? { ok: raw.ok === true } : {}) };
            const bytes = Buffer.byteLength(JSON.stringify(payload));
            if (output.wireBytes + bytes > 1048576)
                throw new ApiError(422, 20003, '事件超限');
            output.count++;
            output.wireBytes += bytes;
            await this.chat.emit(tx, id, raw.type, payload);
            return { event: 'progress', payload };
        }
        if(raw?.block_type==='activity_card' && activities.collect(raw,output))return {event:'pending',payload:{}};
        const bound = await this.chat.toolCards?.bind(tx, user, task, raw);
        return applyEvent(output, raw, bound?.type === 'trusted_card' ? bound.block : undefined);
    });
    if (event.event === 'progress'||event.event==='pending')
        continue;
    if(event.event==='done'){if([...toolCalls.values()].some(c=>!c.ended))throw new ApiError(422,20003,'工具调用未结束');const completed=await this.chat.access.user(user,async tx=>{
     const task=await this.chat.rawTask(tx,user,id);if(task.state!=='running'||task.attempt!==attempt)return;await this.chat.verifyTask(tx,user,task);
     const cards=await activities.commit(tx,user,task.result!.id,task.feedback_enabled?task.feedback_version:null,output,this.chat.clock());
     if(!output.blocks.length)throw new ApiError(422,20003,'生成未返回有效内容');
     for(const card of cards)await this.chat.emit(tx,id,card.event,card.payload);
     await this.chat.finish(tx,user,id,'completed',undefined,output.blocks);
     return true;
    });done=true;
    if(completed&&this.chat.memoryJobs){
     if(heartbeat)clearInterval(heartbeat);
     const start=Date.now(),signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]);
     // Diagnostics intentionally exclude the prompt, candidate, user and error payload.
     try{
      const outcome=await this.chat.suggestMemories(user,id,signal);
      console.debug('Memory suggestions',{task:id,outcome,elapsed_ms:Date.now()-start});
     }catch(error){
      const outcome=controller.signal.aborted?'cancelled':signal.aborted?'timeout':
       error instanceof ApiError?'api_'+error.code:'failed';
      console.warn('Memory suggestions',{task:id,outcome,elapsed_ms:Date.now()-start});
     }
    }
   }
    else await this.chat.access.user(user,async tx=>{
     const task=await this.chat.rawTask(tx,user,id);if(task.state!=='running'||task.attempt!==attempt){controller.abort();return;}
     await this.chat.verifyTask(tx,user,task);await tx.messages.update({where:{generation_task_id:id},data:{body:outputText(output.blocks),blocks:json(output.blocks)}});await this.chat.emit(tx,id,event.event,event.payload);
    });
   }
  }catch(error){
   if(error instanceof DelayedError)throw error;
   const failure=heartbeatError??error;const code=failure instanceof ApiError?failure.code:20001;
   await this.chat.access.user(user,async tx=>{const task=await tx.ai_generation_tasks.findUnique({where:{id}});if(!task||!['queued','running'].includes(task.state)||attempt&&task.attempt!==attempt)return;await this.chat.finish(tx,user,id,'failed',code);}).catch(()=>{});
  }finally{
   if(heartbeat)clearInterval(heartbeat);controller.abort();this.active.delete(id);
   const next=await db.ai_generation_tasks.findFirst({where:{conversation_id:initial.conversation_id,state:'queued'},orderBy:{result:{seq:'asc'}}});
   if(next)try{const job=await this.queue.getJob(next.id);if(job&&await job.getState()==='completed')await job.remove();await this.enqueue(next.id);}catch{}
  }
 }
 async recover(){
  if(this.closing)return;
  const expired=await this.chat.db.ai_generation_tasks.findMany({where:{state:'running',lease_until:{lte:new Date()}},include:{conversation:true},take:50});
  for(const task of expired)await this.chat.access.user(task.conversation.user_id,async tx=>{const current=await tx.ai_generation_tasks.findUnique({where:{id:task.id}});if(current?.state==='running'&&current.lease_until&&+current.lease_until<=Date.now())await this.chat.finish(tx,task.conversation.user_id,task.id,'failed',20002);});
  const tasks=await this.chat.db.ai_generation_tasks.findMany({where:{state:'queued'},orderBy:[{created_at:'asc'},{id:'asc'}],take:100});
  for(const task of tasks){try{const job=await this.queue.getJob(task.id),state=await job?.getState();if(job&&(state==='completed'||state==='failed'))await job.remove();await this.enqueue(task.id);}catch{}}
  await this.chat.db.generation_events.deleteMany({where:{expires_at:{lte:new Date()}}});
 }
 close(){this.closing=true;return this.shutdown??=(async()=>{for(const controller of this.active.values())controller.abort();await this.worker.close();await this.queue.close();})();}
}
