import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {Prisma,PrismaClient} from '@prisma/client';
import Redis from 'ioredis';
import {Queue,Worker,Job} from 'bullmq';
import {Interval} from '@nestjs/schedule';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {CredentialVault,OAuthProvider,OAuthTokens,Metric,HealthSyncDriver,HuaweiGrantExpired} from './provider';
type Tx=Prisma.TransactionClient;
type Actor=Awaited<ReturnType<AuthService['authorize']>>;
type Flow={actor:Actor;authorizationId:string;generation:number;flowVersion:number;expiresAt:number};
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const day=86400000;
const metrics:Metric[]=['sleep_duration','heart_rate','steps'];
const canonical=(o:unknown)=>JSON.stringify(o);
export class HuaweiService{
 readonly queue:Queue;
 private worker?:Worker;
 private cleanupQueue:Queue;
 private cleanupWorker:Worker;
 private vault?:CredentialVault;
 private closing=false;
 private shutdown?:Promise<void>;
 constructor(private db:PrismaClient,private auth:AuthService,private redis:Redis,readonly provider:OAuthProvider,private driver?:HealthSyncDriver,private localPurge?:HealthSyncDriver['purge']){
  if(provider.config.enabled)this.vault=new CredentialVault(provider.config.encryptionKey,provider.config.keyRef);
  const options=redis.options;
  const connection={host:options.host,port:options.port,username:options.username,password:options.password,db:options.db,tls:options.tls};
  this.queue=new Queue('anban-health-sync',{connection:{...connection,maxRetriesPerRequest:1,commandTimeout:3000}});
  this.cleanupQueue=new Queue('anban-huawei-cleanup',{connection:{...connection,maxRetriesPerRequest:1,commandTimeout:3000}});
  this.cleanupWorker=new Worker('anban-huawei-cleanup',job=>this.runCleanup(job),{connection:{...connection,maxRetriesPerRequest:null},concurrency:2});
  // Nodes without a verified data adapter must never consume health-reading jobs.
  if(driver&&provider.config.enabled)this.worker=new Worker('anban-health-sync',job=>this.runSync(job),{connection:{...connection,maxRetriesPerRequest:null},concurrency:2});
  this.queue.on('error',()=>{});this.cleanupQueue.on('error',()=>{});
  this.cleanupWorker.on('error',()=>{});this.worker?.on('error',()=>{});
 }
 private async user<T>(id:string,fn:(tx:Tx)=>Promise<T>,actor?:Actor){
  return this.db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
   const user=await tx.users.findUnique({where:{id}});
   if(!user)throw new ApiError(401,10002,'账号已失效');
   if(actor){
    const s=await tx.user_sessions.findUnique({where:{id:actor.sessionId}});
    if(user.status!=='active'||user.auth_version!==actor.version||!s||s.user_id!==id||s.auth_version!==actor.version||s.revoked_at||+s.expires_at<=Date.now()||+s.absolute_expires_at<=Date.now())throw new ApiError(401,10002,'登录会话已失效');
   }
   return fn(tx);
  },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted,timeout:15000});
 }
 private ensureEnabled(){if(!this.provider.config.enabled||!this.vault)throw new ApiError(503,12003,'华为接入尚未配置或开放');}
 private grant(tx:Tx,id:string){return tx.external_authorizations.upsert({where:{user_id_provider:{user_id:id,provider:'huawei'}},create:{id:randomUUID(),user_id:id},update:{}});}
 private async credential(tx:Tx,id:string,generation:number,tokens:OAuthTokens,oldRefresh?:string){
  const v=this.vault!,context=id+':'+generation;
  const data={access_cipher:v.seal(tokens.access,context+':access'),refresh_cipher:tokens.refresh?v.seal(tokens.refresh,context+':refresh'):oldRefresh??null,key_ref:v.keyRef,expires_at:tokens.expiresAt};
  await tx.authorization_credentials.upsert({where:{authorization_id:id},create:{authorization_id:id,...data},update:data});
 }
 async authorize(token:string){
  const actor=await this.auth.authorize(token);this.ensureEnabled();
  const proof=await this.user(actor.id,async tx=>{
   const g=await this.grant(tx,actor.id);
   if(g.cleanup_status==='queued'||g.cleanup_status==='running'||g.cleanup_status==='failed'&&g.cleanup_mode==='delete')throw new ApiError(409,12005,'先完成历史数据清理再重新授权');
   const current=await tx.external_authorizations.update({where:{id:g.id},data:{flow_version:{increment:1}}});
   return {actor,authorizationId:g.id,generation:g.generation,flowVersion:current.flow_version,expiresAt:Date.now()+600000} satisfies Flow;
  },actor);
  const state=randomBytes(32).toString('base64url');
  try{await this.redis.set('anban:huawei:state:'+sha(state),JSON.stringify(proof),'EX',600);}
  catch{throw new ApiError(503,12002,'授权状态服务暂不可用');}
  return {authorize_url:this.provider.authorizeUrl(state),expires_at:new Date(proof.expiresAt).toISOString()};
 }
 async callback(state:string,code?:string,error?:string){
  this.ensureEnabled();
  let raw:unknown;try{raw=await this.redis.call('GETDEL','anban:huawei:state:'+sha(state));}catch{throw new ApiError(503,12002,'授权状态服务暂不可用');}
  if(typeof raw!=='string')throw new ApiError(400,12004,'授权请求已失效，请重新发起');
  const proof=JSON.parse(raw) as Flow;
  const verify=async(tx:Tx)=>{
   const g=await tx.external_authorizations.findUnique({where:{id:proof.authorizationId}});
   if(!g||g.user_id!==proof.actor.id||g.generation!==proof.generation||g.flow_version!==proof.flowVersion||proof.expiresAt<=Date.now())throw new ApiError(400,12004,'授权请求已失效，请重新发起');
   return g;
  };
  await this.user(proof.actor.id,verify,proof.actor);
  if(error)return this.statusFor(proof.actor);
  const tokens=await this.provider.exchange(code!);
  await this.user(proof.actor.id,async tx=>{
   const g=await verify(tx),generation=g.generation+1;
   await this.credential(tx,g.id,generation,tokens);
   await tx.external_authorizations.update({where:{id:g.id},data:{status:'active',generation,scopes:tokens.scopes,revoked_at:null}});
   await tx.health_sync_logs.updateMany({where:{task:{batch:{authorization_id:g.id,generation:{lt:generation}}},status:'running'},data:{status:'cancelled',finished_at:new Date()}});
   await tx.health_sync_tasks.updateMany({where:{batch:{authorization_id:g.id,generation:{lt:generation}},state:{in:['queued','running']}},data:{state:'cancelled',cursor_value:null}});
   await tx.health_sync_batches.updateMany({where:{authorization_id:g.id,generation:{lt:generation},status:{in:['queued','running']}},data:{status:'revoked'}});
  },proof.actor);
  // A completed OAuth grant must not be reported as failed if data sync is unavailable.
  // Sync remains a separate, queryable operation and can be requested again by the app.
  if(this.driver&&tokens.scopes.some(s=>Object.values(this.driver!.requiredScopes).includes(s)))
   await this.startFor(proof.actor,{trigger:'startup'},randomUUID()).catch(()=>{});
  return this.statusFor(proof.actor);
 }
 private async statusFor(actor:Actor){
  return this.user(actor.id,async tx=>{
   const g=await tx.external_authorizations.findUnique({where:{user_id_provider:{user_id:actor.id,provider:'huawei'}}});
   return {status:g?.status??'none',scopes:g?.status==='active'?g.scopes:[],data_access:'unverified',...(g?.last_synced_at?{last_sync_at:g.last_synced_at.toISOString()}:{})};
  },actor);
 }
 async status(token:string){return this.statusFor(await this.auth.authorize(token));}
 private async once(tx:Tx,actor:Actor,operation:string,key:string,input:unknown,fn:()=>Promise<unknown>){
  const digest=sha(canonical(input));
  const old=await tx.idempotency_records.findUnique({where:{user_id_operation_idem_key:{user_id:actor.id,operation,idem_key:key}}});
  if(old){if(old.request_digest!==digest||+old.expires_at<=Date.now())throw new ApiError(409,90002,'幂等标识已使用或过期');return old.result as any;}
  const result=await fn();
  await tx.idempotency_records.create({data:{id:randomUUID(),user_id:actor.id,operation,idem_key:key,request_digest:digest,result:JSON.parse(JSON.stringify(result)),expires_at:new Date(Date.now()+day)}});
  return result as any;
 }
 async revoke(token:string,history:'keep'|'delete',key:string){
  const actor=await this.auth.authorize(token);
  const result=await this.user(actor.id,tx=>this.once(tx,actor,'huawei.revoke',key,{history},async()=>{
   const g=await this.grant(tx,actor.id);
   const pending=await tx.authorization_cleanup_tasks.findFirst({where:{authorization_id:g.id,status:{in:['queued','running']}}});
   if(pending){if(pending.mode!==history)throw new ApiError(409,12005,'另一项清理正在进行');return {id:pending.id,status:pending.status};}
   const id=randomUUID(),generation=g.generation;
   await tx.external_authorizations.update({where:{id:g.id},data:{status:'revoked',generation:{increment:1},flow_version:{increment:1},revoked_at:new Date(),cleanup_job_id:id,cleanup_status:'queued',cleanup_mode:history,cleanup_generation:generation}});
   await tx.authorization_credentials.deleteMany({where:{authorization_id:g.id}});
   await tx.health_sync_logs.updateMany({where:{task:{batch:{authorization_id:g.id,generation:{lte:generation}}},status:'running'},data:{status:'cancelled',finished_at:new Date()}});
   await tx.health_sync_tasks.updateMany({where:{batch:{authorization_id:g.id,generation:{lte:generation}},state:{in:['queued','running']}},data:{state:'cancelled',cursor_value:null}});
   await tx.health_sync_batches.updateMany({where:{authorization_id:g.id,generation:{lte:generation}},data:{status:'revoked'}});
   await tx.authorization_cleanup_tasks.create({data:{id,authorization_id:g.id,generation,mode:history}});
   return {id,status:'queued'};
  }),actor);
  await this.enqueue('cleanup',result.id);return result;
 }
 async cleanup(token:string,id:string){
  const actor=await this.auth.authorize(token);
  const row=await this.db.authorization_cleanup_tasks.findFirst({where:{id,authorization:{user_id:actor.id}}});
  if(!row)throw new ApiError(404,90006,'清理任务不存在');
  return {id:row.id,status:row.status,...(row.error_code?{error_code:row.error_code}:{})};
 }
 async sync(token:string,input:{trigger:'manual'|'startup';metrics?:Metric[]},key:string){return this.startFor(await this.auth.authorize(token),input,key);}
 private async startFor(actor:Actor,input:{trigger:'manual'|'startup';metrics?:Metric[]},key:string){
  const result=await this.user(actor.id,async tx=>{
   const g=await this.grant(tx,actor.id);
   if(g.status!=='active')throw new ApiError(403,12001,'请先完成华为授权');
   if(!this.driver||!this.provider.config.enabled)throw new ApiError(503,12003,'健康数据读取与入库适配尚未验证，暂不开放同步');
   const result=await this.once(tx,actor,'health.sync',key,input,async()=>{
   const requested=[...new Set(input.metrics??metrics)].sort() as Metric[];
   const scopes=g.scopes as string[];
   if(!requested.some(m=>this.driver!.requiredScopes[m]&&scopes.includes(this.driver!.requiredScopes[m]!)))throw new ApiError(403,12001,'所选指标未获授权');
   const active=await tx.health_sync_batches.findFirst({where:{authorization_id:g.id,generation:g.generation,status:{in:['queued','running']}},orderBy:{created_at:'desc'},include:{tasks:true}});
   if(active){if(requested.some(m=>!active.tasks.some(t=>t.metric===m)))throw new ApiError(409,12005,'当前同步指标集合不同，请完成后重试');return this.snapshot(tx,active.id);}
   const latest=await tx.health_sync_batches.findFirst({where:{authorization_id:g.id,generation:g.generation},orderBy:{created_at:'desc'},include:{tasks:true}});
   if(latest&&Date.now()-+latest.created_at<(input.trigger==='startup'?900000:60000)){
    if(requested.some(m=>!latest.tasks.some(t=>t.metric===m)))throw new ApiError(409,12005,'同步冷却中，请稍后同步其他指标');
    return this.snapshot(tx,latest.id);
   }
   const id=randomUUID(),end=new Date();
   const cutoff=+end-30*day;
   const previous=await tx.health_sync_tasks.findMany({where:{batch:{authorization_id:g.id},state:'success',range_end:{gte:new Date(cutoff)}},orderBy:{covered_to:'desc'}});
   const ranges=requested.map(metric=>{
    const successful=previous.filter(t=>t.metric===metric&&t.state==='success'&&t.covered_from&&t.covered_to),last=successful[0],phase=last?'incremental':'initial';
    // Only committed coverage is authoritative. Cancelled, failed, or never-created
    // backfill must not disappear just because the recent seven days succeeded.
    let coveredThrough=cutoff;
    for(const t of [...successful].sort((a,b)=>+a.covered_from!-+b.covered_from!)){
     if(+t.covered_from!>coveredThrough)break;
     coveredThrough=Math.max(coveredThrough,+t.covered_to!);
    }
    const gap=last&&coveredThrough<+last.covered_to!?coveredThrough:Infinity;
    const start=last?Math.max(cutoff,Math.min(+last.covered_to!-day,gap)):+end-7*day;
    return {metric,phase,start:new Date(start)};
   });
   const phase=ranges.some(t=>t.phase==='initial')?'initial':'incremental';
   await tx.health_sync_batches.create({data:{id,authorization_id:g.id,generation:g.generation,trigger_type:input.trigger,phase}});
   for(const {metric,phase,start} of ranges){
    const allowed=!!this.driver!.requiredScopes[metric]&&scopes.includes(this.driver!.requiredScopes[metric]!);
    await tx.health_sync_tasks.create({data:{id:randomUUID(),batch_id:id,metric,phase,range_start:start,range_end:end,state:allowed?'queued':'skipped',error_code:allowed?null:12001}});
   }
   return this.snapshot(tx,id);
   });
   const batch=await tx.health_sync_batches.findUnique({where:{id:result.id}});
   if(!batch||batch.authorization_id!==g.id||batch.generation!==g.generation)throw new ApiError(409,90002,'幂等标识属于旧授权，请使用新标识');
   return result;
  },actor);
  await this.recover();return result;
 }
 private async snapshot(tx:Tx|PrismaClient,id:string){
  const batch=await tx.health_sync_batches.findUniqueOrThrow({where:{id},include:{tasks:{orderBy:{created_at:'asc'}}}});
  const list=[...new Set(batch.tasks.map(t=>t.metric))].map(metric=>{
   const all=batch.tasks.filter(t=>t.metric===metric),last=all.find(t=>t.phase==='backfill')??all[0];
   const covered=all.filter(t=>t.last_success_at&&t.covered_from&&t.covered_to);
   const from=covered.length?new Date(Math.min(...covered.map(t=>+t.covered_from!))):null;
   const to=covered.length?new Date(Math.max(...covered.map(t=>+t.covered_to!))):null;
   return {metric,status:last.state==='cancelled'?'skipped':last.state,...(from?{from:from.toISOString().slice(0,10),to:to!.toISOString().slice(0,10),last_success_at:new Date(Math.max(...covered.map(t=>+t.last_success_at!))).toISOString()}:{}),...(last.error_code?{error_code:last.error_code}:{})};
  });
  return {id:batch.id,status:batch.status,phase:batch.phase,metrics:list};
 }
 async get(token:string,id:string){
  const actor=await this.auth.authorize(token);
  const row=await this.db.health_sync_batches.findFirst({where:{id,authorization:{user_id:actor.id}}});
  if(!row)throw new ApiError(404,90006,'同步任务不存在');
  return this.snapshot(this.db,id);
 }
 async latest(token:string){
  const actor=await this.auth.authorize(token);
  const row=await this.db.health_sync_batches.findFirst({where:{authorization:{user_id:actor.id}},orderBy:[{created_at:'desc'},{id:'desc'}]});
  if(!row)throw new ApiError(404,90006,'暂无同步记录');return this.snapshot(this.db,row.id);
 }
 async history(token:string,limit:number,cursor?:string){
  const actor=await this.auth.authorize(token);let after:{at:string;id:string;user:string}|undefined;
  if(cursor)try{after=JSON.parse(Buffer.from(cursor,'base64url').toString());if(!after||after.user!==actor.id||!after.id||!Number.isFinite(Date.parse(after.at)))throw Error();}catch{throw new ApiError(400,90001,'游标无效');}
  const rows=await this.db.health_sync_batches.findMany({where:{authorization:{user_id:actor.id},...(after?{OR:[{created_at:{lt:new Date(after.at)}},{created_at:new Date(after.at),id:{lt:after.id}}]}:{})},orderBy:[{created_at:'desc'},{id:'desc'}],take:limit+1});
  const items=await Promise.all(rows.slice(0,limit).map(r=>this.snapshot(this.db,r.id))),last=rows[limit-1];
  return {items,has_more:rows.length>limit,...(rows.length>limit?{next_cursor:Buffer.from(JSON.stringify({at:last.created_at.toISOString(),id:last.id,user:actor.id})).toString('base64url')}:{})};
 }
 private async enqueue(name:string,id:string){const queue=name==='cleanup'?this.cleanupQueue:this.queue;try{if(!await queue.getJob(id))await queue.add(name,{id},{jobId:id,attempts:3,backoff:{type:'exponential',delay:1000},removeOnComplete:{age:86400},removeOnFail:{age:86400}});}catch{}}
 @Interval(15000)
 async recover(){
  if(this.closing)return;
  const cleanups=await this.db.authorization_cleanup_tasks.findMany({where:{status:'queued'},take:50});
  for(const t of cleanups)await this.enqueue('cleanup',t.id);
  if(!this.worker)return;
  const tasks=await this.db.health_sync_tasks.findMany({where:{state:'queued'},take:100,orderBy:{created_at:'asc'}});
  for(const t of tasks)await this.enqueue('sync',t.id);
 }
 private async runCleanup(job:Job){
  const record=await this.db.authorization_cleanup_tasks.findUnique({where:{id:job.data.id},include:{authorization:true}});
  if(!record||record.status==='completed')return;
  try{
   await this.user(record.authorization.user_id,async tx=>{
    const current=await tx.authorization_cleanup_tasks.findUniqueOrThrow({where:{id:record.id}});
    if(current.status==='completed')return;
    if(current.mode==='delete'){
     const imported=await tx.health_sync_logs.aggregate({where:{task:{batch:{authorization_id:record.authorization_id,generation:{lte:record.generation}}}},_sum:{applied:true}});
     const purge=this.localPurge??this.driver?.purge?.bind(this.driver);
     if(imported._sum.applied&&!purge)throw new ApiError(503,12003,'数据清理适配尚未就绪');
     if(purge)await purge(tx,{userId:record.authorization.user_id,authorizationId:record.authorization_id,throughGeneration:record.generation});
     const where={batch:{authorization_id:record.authorization_id,generation:{lte:record.generation}}};
     await tx.health_sync_logs.deleteMany({where:{task:where}});
     await tx.health_sync_tasks.deleteMany({where});
     await tx.health_sync_batches.deleteMany({where:{authorization_id:record.authorization_id,generation:{lte:record.generation}}});
    }
    await tx.authorization_cleanup_tasks.update({where:{id:record.id},data:{status:'completed',error_code:null}});
    await tx.external_authorizations.updateMany({where:{id:record.authorization_id,cleanup_job_id:record.id},data:{cleanup_status:'completed',cleanup_error:null,...(current.mode==='delete'?{last_synced_at:null}:{})}});
   });
  }catch(error){
   const code=error instanceof ApiError?error.code:12002;
   await this.db.authorization_cleanup_tasks.update({where:{id:record.id},data:{status:job.attemptsMade+1<3?'queued':'failed',error_code:code}});
   await this.db.external_authorizations.updateMany({where:{id:record.authorization_id,cleanup_job_id:record.id},data:{cleanup_status:job.attemptsMade+1<3?'queued':'failed',cleanup_error:code}});
   throw Error('cleanup failed');
  }
 }
 private async accessToken(authorizationId:string,generation:number){
  const g=await this.db.external_authorizations.findUniqueOrThrow({where:{id:authorizationId}});
  return this.user(g.user_id,async tx=>{
   const live=await tx.external_authorizations.findUniqueOrThrow({where:{id:g.id}});
   const owner=await tx.users.findUniqueOrThrow({where:{id:g.user_id}});
   if(owner.status!=='active'||live.status!=='active'||live.generation!==generation)throw new ApiError(403,12001,'授权已撤回');
   const c=await tx.authorization_credentials.findUniqueOrThrow({where:{authorization_id:g.id}});
   const context=g.id+':'+generation,v=this.vault!;
   if(+c.expires_at>Date.now()+30000)return v.open(c.access_cipher,context+':access',c.key_ref);
   if(!c.refresh_cipher)throw new HuaweiGrantExpired();
   const tokens=await this.provider.refresh(v.open(c.refresh_cipher,context+':refresh',c.key_ref));
   const scopes=tokens.scopes.filter(s=>(live.scopes as string[]).includes(s));
   await this.credential(tx,g.id,generation,{...tokens,scopes},c.refresh_cipher);
   await tx.external_authorizations.update({where:{id:g.id},data:{scopes}});
   return tokens.access;
  });
 }
 private async summarize(tx:Tx,batchId:string){
  const b=await tx.health_sync_batches.findUniqueOrThrow({where:{id:batchId},include:{tasks:true,authorization:true}});
  const owner=await tx.users.findUniqueOrThrow({where:{id:b.authorization.user_id}});
  if(owner.status!=='active'||b.generation!==b.authorization.generation||b.authorization.status!=='active'){await tx.health_sync_batches.update({where:{id:b.id},data:{status:'revoked'}});return;}
  if(b.tasks.some(t=>t.state==='queued'||t.state==='running')){await tx.health_sync_batches.update({where:{id:b.id},data:{status:b.tasks.some(t=>t.state==='running'||t.state==='success')?'running':'queued'}});return;}
  const successful=b.tasks.filter(t=>t.state==='success');
  const needBackfill=successful.filter(t=>t.phase==='initial');
  if(b.phase==='initial'&&needBackfill.length){
   for(const t of needBackfill)await tx.health_sync_tasks.create({data:{id:randomUUID(),batch_id:b.id,metric:t.metric,phase:'backfill',range_start:new Date(+t.range_end-30*day),range_end:t.range_start}});
   await tx.health_sync_batches.update({where:{id:b.id},data:{phase:'backfill',status:'queued'}});return;
  }
  const failed=b.tasks.some(t=>t.state==='failed');
  await tx.health_sync_batches.update({where:{id:b.id},data:{status:failed?(successful.length?'partial':'failed'):'success'}});
  if(successful.length)await tx.external_authorizations.update({where:{id:b.authorization_id},data:{last_synced_at:new Date(Math.max(...successful.map(t=>+t.covered_to!)))}});
 }
 private async runSync(job:Job){
  const task=await this.db.health_sync_tasks.findUnique({where:{id:job.data.id},include:{batch:{include:{authorization:true}}}});
  if(!task||['success','skipped','cancelled'].includes(task.state))return;
  const owner=task.batch.authorization.user_id,generation=task.batch.generation;
  let attempt=0;
  try{
   attempt=await this.user(owner,async tx=>{
    const current=await tx.health_sync_tasks.findUniqueOrThrow({where:{id:task.id}});
    if(['success','skipped','cancelled'].includes(current.state))return 0;
    if(current.state==='running')await tx.health_sync_logs.updateMany({where:{task_id:task.id,attempt:current.attempts,status:'running'},data:{status:'failed',error_code:12002,finished_at:new Date()}});
    if(current.attempts>=3){
     await tx.health_sync_tasks.update({where:{id:task.id},data:{state:'failed',error_code:12002}});
     await this.summarize(tx,task.batch_id);return 0;
    }
    const grant=await tx.external_authorizations.findUniqueOrThrow({where:{id:task.batch.authorization_id}});
    if(grant.status!=='active'||grant.generation!==generation)throw new ApiError(403,12001,'授权已撤回');
    if(!(grant.scopes as string[]).includes(this.driver!.requiredScopes[task.metric as Metric]!)){
     await tx.health_sync_tasks.update({where:{id:task.id},data:{state:'skipped',error_code:12001}});
     await this.summarize(tx,task.batch_id);return 0;
    }
    const attempt=current.attempts+1;
    await tx.health_sync_tasks.update({where:{id:task.id},data:{attempts:attempt,state:'running',error_code:null}});
    await tx.health_sync_logs.create({data:{id:randomUUID(),task_id:task.id,attempt,status:'running'}});
    await this.summarize(tx,task.batch_id);return attempt;
   });
   if(!attempt){await this.recover();return;}
   const access=await this.accessToken(task.batch.authorization_id,generation);
   let cursor=task.cursor_value??undefined;
   for(let pageIndex=0;pageIndex<100;pageIndex++){
    const live=await this.db.external_authorizations.findUniqueOrThrow({where:{id:task.batch.authorization_id},include:{user:true}});
    if(live.user.status!=='active'||live.status!=='active'||live.generation!==generation||!(live.scopes as string[]).includes(this.driver!.requiredScopes[task.metric as Metric]!))throw new ApiError(403,12001,'授权已撤回');
    const page=await this.driver!.read({metric:task.metric as Metric,accessToken:access,from:task.range_start,to:task.range_end,cursor});
     // Coverage is cumulative for the whole requested window, not just the last page.
     if(!Number.isFinite(+page.coveredFrom)||!Number.isFinite(+page.coveredTo)||+page.coveredFrom!==+task.range_start||+page.coveredTo>+task.range_end||+page.coveredFrom>+page.coveredTo||!page.nextCursor&&+page.coveredTo!==+task.range_end||page.nextCursor&&page.nextCursor===cursor)throw new ApiError(503,12002,'数据窗口无法验证');
    await this.user(owner,async tx=>{
     const grant=await tx.external_authorizations.findUniqueOrThrow({where:{id:task.batch.authorization_id}});
     const current=await tx.health_sync_tasks.findUniqueOrThrow({where:{id:task.id}});
     if(current.attempts!==attempt||current.state!=='running')throw new ApiError(409,12005,'旧任务尝试已失效');
     const user=await tx.users.findUniqueOrThrow({where:{id:owner}});
     if(user.status!=='active'||grant.status!=='active'||grant.generation!==generation||!(grant.scopes as string[]).includes(this.driver!.requiredScopes[task.metric as Metric]!))throw new ApiError(403,12001,'授权已撤回');
     const counts=await this.driver!.persist(tx,{userId:owner,authorizationId:grant.id,generation,metric:task.metric as Metric},page);
     if(!Number.isSafeInteger(counts.received)||!Number.isSafeInteger(counts.applied)||counts.applied<0||counts.received<counts.applied)throw new ApiError(503,12002,'入库统计无法验证');
     await tx.health_sync_logs.update({where:{task_id_attempt:{task_id:task.id,attempt}},data:{received:{increment:counts.received},applied:{increment:counts.applied},status:page.nextCursor?'running':'success',finished_at:page.nextCursor?null:new Date()}});
     await tx.health_sync_tasks.update({where:{id:task.id},data:{cursor_value:page.nextCursor??null,state:page.nextCursor?'running':'success',covered_from:page.coveredFrom,covered_to:page.coveredTo,last_success_at:page.nextCursor?null:new Date()}});
     if(!page.nextCursor)await this.summarize(tx,task.batch_id);
    });
    if(!page.nextCursor){await this.recover();return;}cursor=page.nextCursor;
   }
   throw new ApiError(503,12002,'单轮页数达到限制，等待重试');
  }catch(error){
   const code=error instanceof ApiError?error.code:12002;
   const retry=code===12002&&(attempt?attempt<3:job.attemptsMade+1<3);
   await this.user(owner,async tx=>{
    const current=await tx.health_sync_tasks.findUnique({where:{id:task.id}});if(!current)return;
    if(['cancelled','skipped','success'].includes(current.state)||attempt&&current.attempts!==attempt)return;
    await tx.health_sync_tasks.update({where:{id:task.id},data:{state:retry?'queued':code===12001?'cancelled':'failed',error_code:code}});
    if(attempt)await tx.health_sync_logs.update({where:{task_id_attempt:{task_id:task.id,attempt}},data:{status:'failed',error_code:code,finished_at:new Date()}});
    if(error instanceof HuaweiGrantExpired){
     await tx.external_authorizations.updateMany({where:{id:task.batch.authorization_id,generation,status:'active'},data:{status:'expired',generation:{increment:1}}});
     await tx.authorization_credentials.deleteMany({where:{authorization_id:task.batch.authorization_id,authorization:{generation:generation+1,status:'expired'}}});
    }
    await this.summarize(tx,task.batch_id);
   });
   await this.recover();
   if(retry)throw Error('sync retry required');
  }
 }
 onModuleDestroy(){
  this.closing=true;
  return this.shutdown??=(async()=>{await Promise.all([this.worker?.close(),this.cleanupWorker.close()]);await Promise.all([this.queue.close(),this.cleanupQueue.close()]);})();
 }
}
