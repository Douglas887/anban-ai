import {createHash,randomUUID} from 'node:crypto';
import {Prisma,PrismaClient,health_record_corrections,manual_health_records} from '@prisma/client';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {Metric} from '../huawei/provider';
import {ManualInput,Range,ListQuery,CorrectionInput} from './schemas';
import {addDays,calendarDays,dayBounds,localDay,midnight} from './time';
import {METRICS,UNITS,Observation,Coverage,summarizeMetric,aggregateValues,aggregation,windowCovered} from './statistics';
export type HealthSourceScope={authorization_id:string;generation:number};
type Tx=Prisma.TransactionClient;
type Actor=Awaited<ReturnType<AuthService['authorize']>>;
type Source={id:string;authorization_id:string;authorization:{id:string;user_id:string;provider:string}};
type StoredRow={id:string;source_id:string;measured_at:Date;ends_at:Date|null;synced_at:Date;generation:number;version:number;current_correction_id:string|null;source:Source;duration_sec?:number|null;steps?:number;bpm?:number};
type Delegate={findMany(args:unknown):Promise<StoredRow[]>;findFirst(args:unknown):Promise<StoredRow|null>;update(args:unknown):Promise<StoredRow>;updateMany(args:unknown):Promise<{count:number}>;deleteMany(args:unknown):Promise<{count:number}>};
type Outcome={data:unknown;resource?:{kind:string;id:string}};
const includeSource={source:{include:{authorization:{select:{id:true,user_id:true,provider:true}}}}};
const canonical=(v:any):string=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const absent=():never=>{throw new ApiError(404,90006,'记录不存在或不可见');};
const badVersion=():never=>{throw new ApiError(409,90004,'记录已变更，请刷新后重试');};
export class HealthService{
 constructor(private db:PrismaClient,private auth:AuthService){}
 private table(tx:Tx,metric:Metric):Delegate{
  return {sleep_duration:tx.sleep_records,heart_rate:tx.heart_rate_records,steps:tx.step_records,activity_duration:tx.activity_records}[metric] as unknown as Delegate;
 }
 private async verify(tx:Tx,actor:Actor){
  const user=await tx.users.findUnique({where:{id:actor.id}}),session=await tx.user_sessions.findUnique({where:{id:actor.sessionId}});
  if(!user||user.status!=='active'||user.auth_version!==actor.version||!session||session.user_id!==actor.id||session.auth_version!==actor.version||session.revoked_at||+session.expires_at<=Date.now()||+session.absolute_expires_at<=Date.now())throw new ApiError(401,10002,'登录会话已失效');
 }
 private async read<T>(token:string,fn:(tx:Tx,id:string,tz:string)=>Promise<T>){
  const actor=await this.auth.authorize(token);
  return this.db.$transaction(async tx=>{await this.verify(tx,actor);const settings=await tx.user_settings.findUnique({where:{user_id:actor.id}});return fn(tx,actor.id,settings?.timezone??'Asia/Shanghai');},{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:30000});
 }
 private async write(token:string,operation:string,key:string,input:unknown,fn:(tx:Tx,id:string)=>Promise<Outcome>){
  const actor=await this.auth.authorize(token),digest=sha(canonical(input));
  return this.db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.id} FOR UPDATE`;await this.verify(tx,actor);
   const old=await tx.idempotency_records.findUnique({where:{user_id_operation_idem_key:{user_id:actor.id,operation,idem_key:key}}});
   if(old){
    if(old.request_digest!==digest||+old.expires_at<=Date.now()||(old.result as any)?.deleted)throw new ApiError(409,90002,'幂等标识已使用、过期或原记录已删除');
    return old.result;
   }
   const outcome=await fn(tx,actor.id),result=JSON.parse(JSON.stringify(outcome.data));
   await tx.idempotency_records.create({data:{id:randomUUID(),user_id:actor.id,operation,idem_key:key,request_digest:digest,result,resource_kind:outcome.resource?.kind,resource_id:outcome.resource?.id,expires_at:new Date(Date.now()+86400000)}});
   return result;
  },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted,timeout:30000});
 }
 private bounds(input:Range,tz:string){const days=calendarDays(input.start_date,input.end_date);return {days,start:midnight(days[0],tz),end:dayBounds(days.at(-1)!,tz).end};}
 private cursor(input:string|undefined,scope:unknown){
  const binding=sha(canonical(scope));if(!input)return {binding};
  try{
   const value=JSON.parse(Buffer.from(input,'base64url').toString());
   if(value.binding!==binding||typeof value.id!=='string'||value.id.length>36||typeof value.at!=='string'||!Number.isFinite(Date.parse(value.at)))throw Error();
   return {binding,id:value.id as string,at:new Date(value.at)};
  }catch{throw new ApiError(400,90001,'游标与查询条件不匹配');}
 }
 private page<T extends {id:string}>(rows:T[],limit:number,binding:string,at:(r:T)=>Date){
  const items=rows.slice(0,limit),last=items.at(-1);
  return {items,has_more:rows.length>limit,...(rows.length>limit&&last?{next_cursor:Buffer.from(JSON.stringify({binding,id:last.id,at:at(last).toISOString()})).toString('base64url')}:{})};
 }
 private manualView(r:manual_health_records){return {id:r.id,entry:{kind:r.kind,at:r.at.toISOString(),...(r.duration_minutes!==null?{duration_minutes:r.duration_minutes}:{}),...(r.description!==null?{description:r.description}:{})}};}
 manualCreate(token:string,input:ManualInput,key:string){
  const data={...input,at:new Date(input.at).toISOString()};
  return this.write(token,'health.manual.create',key,data,async(tx,id)=>{
   const row=await tx.manual_health_records.create({data:{id:randomUUID(),user_id:id,...data,at:new Date(data.at)}});
   return {data:this.manualView(row),resource:{kind:'health_manual',id:row.id}};
  });
 }
 manualList(token:string,input:ListQuery){return this.read(token,(tx,id,tz)=>this.manualListInTransaction(tx,id,tz,input));}
 async manualListInTransaction(tx:Tx,id:string,tz:string,input:ListQuery){
  const {start,end}=this.bounds(input,tz),cursor=this.cursor(input.cursor,{user:id,kind:'manual',start:input.start_date,end:input.end_date,tz});
  const rows=await tx.manual_health_records.findMany({where:{user_id:id,at:{gte:start,lt:end},...(cursor.id?{OR:[{at:{lt:cursor.at}},{at:cursor.at,id:{lt:cursor.id}}]}:{})},orderBy:[{at:'desc'},{id:'desc'}],take:input.limit+1});
  const page=this.page(rows,input.limit,cursor.binding,r=>r.at);return {...page,items:page.items.map(r=>this.manualView(r))};
 }
 manualDelete(token:string,id:string,key:string){return this.write(token,'health.manual.delete',key,{id},async(tx,user)=>{
  const row=await tx.manual_health_records.findFirst({where:{id,user_id:user}});if(!row)return absent();
  await tx.manual_health_records.delete({where:{id}});
  await tx.idempotency_records.updateMany({where:{user_id:user,resource_kind:'health_manual',resource_id:id},data:{result:{deleted:true}}});
  return {data:{changed:true}};
 });}
 private observation(r:StoredRow,metric:Metric,corrections:Map<string,health_record_corrections>):Observation{
  const c=r.current_correction_id?corrections.get(r.current_correction_id):undefined;
  const valid=!!c&&c.record_id===r.id&&c.source_id===r.source_id&&c.metric===metric&&c.generation===r.generation&&c.record_version===r.version&&c.is_current&&!c.revoked_at;
  const value=metric==='heart_rate'?r.bpm:metric==='steps'?r.steps:r.duration_sec===null||r.duration_sec===undefined?NaN:r.duration_sec/60;
  return {id:r.id,metric,start:r.measured_at,end:r.ends_at??undefined,value:value??NaN,source:r.source.authorization.provider,authorizationId:r.source.authorization_id,generation:r.generation,syncedAt:r.synced_at,
   ...(r.current_correction_id&&!valid||metric!=='heart_rate'&&(!r.ends_at||+r.ends_at<=+r.measured_at)?{broken:true}:{}),...(valid?{invalid:c.kind==='invalid',...(c.kind==='replace'?{correctedValue:Number(c.value)}:{})}:{})};
 }
 private async correctionMap(tx:Tx,id:string,rows:StoredRow[]){
  const ids=rows.map(r=>r.current_correction_id).filter((v):v is string=>!!v);
  const list=ids.length?await tx.health_record_corrections.findMany({where:{id:{in:ids},user_id:id}}):[];
  return new Map(list.map(c=>[c.id,c]));
 }
 private window(metric:Metric,start:Date,end:Date){
  const anchored={measured_at:{gte:start,lt:end},ends_at:null};
  return metric==='sleep_duration'?{OR:[{ends_at:{gte:start,lt:end}},anchored]}:metric==='heart_rate'?{measured_at:{gte:start,lt:end}}:{OR:[{measured_at:{lt:end},ends_at:{gt:start}},anchored]};
 }
 private async load(tx:Tx,id:string,start:Date,end:Date,scope?:HealthSourceScope){
  const raw=await Promise.all(METRICS.map(async metric=>({metric,rows:await this.table(tx,metric).findMany({where:{source:{authorization:{user_id:id},...(scope?{authorization_id:scope.authorization_id}:{})},...(scope?{generation:scope.generation}:{}),...this.window(metric,start,end)},include:includeSource,take:50001})})));
  if(raw.reduce((n,r)=>n+r.rows.length,0)>50000)throw new ApiError(422,13001,'数据量过大，请缩小日期范围');
  const corrections=await this.correctionMap(tx,id,raw.flatMap(r=>r.rows));
  const rows=raw.flatMap(({metric,rows})=>rows.map(r=>this.observation(r,metric,corrections)));
  const tasks=await tx.health_sync_tasks.findMany({where:{state:'success',covered_from:{lt:end},covered_to:{gt:start},batch:{authorization:{user_id:id},...(scope?{authorization_id:scope.authorization_id,generation:scope.generation}:{})}},include:{batch:{select:{authorization_id:true,generation:true}}}});
  const coverage:Coverage[]=tasks.map(t=>({metric:t.metric as Metric,authorizationId:t.batch.authorization_id,generation:t.batch.generation,from:t.covered_from!,to:t.covered_to!}));
  return {rows,coverage};
 }
 private indexed(days:string[],tz:string,rows:Observation[]){
  const index=new Map(days.map(day=>[day,[] as Observation[]]));
  for(const r of rows){
   if(r.metric==='sleep_duration'||r.metric==='heart_rate'){
    const day=localDay(r.metric==='sleep_duration'?r.end??r.start:r.start,tz);index.get(day)?.push(r);
   }else if(r.end){
    const first=localDay(r.start,tz),last=localDay(new Date(+r.end-1),tz);
    const from=first<days[0]?days[0]:first,to=last>days.at(-1)!?days.at(-1)!:last;
    if(from<=to)for(const day of calendarDays(from,to))index.get(day)?.push(r);
   }else index.get(localDay(r.start,tz))?.push(r);
  }
  return index;
 }
 private async daily(tx:Tx,id:string,tz:string,days:string[],now:Date,scope?:HealthSourceScope){
  const {rows,coverage}=await this.load(tx,id,midnight(days[0],tz),dayBounds(days.at(-1)!,tz).end,scope),index=this.indexed(days,tz,rows);
  return days.map(day=>({day,values:METRICS.map(metric=>summarizeMetric(day,tz,metric,index.get(day)!,coverage,now))}));
 }
 overview(token:string,date?:string){return this.read(token,(tx,id,tz)=>this.overviewInTransaction(tx,id,tz,date));}
 async overviewInTransaction(tx:Tx,id:string,tz:string,date?:string,scope?:HealthSourceScope){
  const [result]=await this.daily(tx,id,tz,[date??localDay(new Date(),tz)],new Date(),scope);return {day:result.day,values:result.values.map(v=>v.reading)};
 }
 summaries(token:string,input:Range){return this.read(token,async(tx,id,tz)=>{
  const {days}=this.bounds(input,tz);return (await this.daily(tx,id,tz,days,new Date())).map(r=>({day:r.day,values:r.values.map(v=>v.reading)}));
 });}
 async baselineRows(tx:Tx,id:string,tz:string,date:string,metric:Metric,now:Date,scope?:HealthSourceScope){
  const days=calendarDays(addDays(date,-30),addDays(date,-1)),data=await this.daily(tx,id,tz,days,now,scope);
  return [7,30].map(window=>{
   const values=data.slice(-window).map(r=>r.values.find(v=>v.reading.metric===metric)!).filter(v=>v.reading.status==='available'&&v.reading.value!==undefined);
   const cumulativeToday=date===localDay(now,tz)&&(metric==='steps'||metric==='activity_duration');
   return {metric,days:window,valid_days:values.length,unit:UNITS[metric],label:values.length===0?'missing':cumulativeToday||values.length===window?'incomparable':'insufficient_data',...(values.length===window&&!cumulativeToday?{mean:Math.round(values.reduce((n,v)=>n+v.reading.value!,0)/window*10000)/10000}:{})};
  });
 }
 baselines(token:string,input:{date:string;metric:Metric}){return this.read(token,(tx,id,tz)=>this.baselineRows(tx,id,tz,input.date,input.metric,new Date()));}
 trends(token:string,input:{metric:Metric;range?:string;start_date?:string;end_date?:string;granularity:string}){return this.read(token,(tx,id,tz)=>this.trendsInTransaction(tx,id,tz,input));}
 async trendsInTransaction(tx:Tx,id:string,tz:string,input:{metric:Metric;range?:string;start_date?:string;end_date?:string;granularity:string},scope?:HealthSourceScope){
   const now=new Date(),end=input.range?localDay(now,tz):input.end_date!,length=({'1d':1,'7d':7,'30d':30,'90d':90,'1y':365} as Record<string,number>)[input.range??''];
   const start=input.range?addDays(end,1-length):input.start_date!,days=calendarDays(start,end),metric=input.metric;
   const granularity=input.granularity==='auto'?(days.length<=90?'day':'week'):input.granularity;
   if(granularity==='hour'){
    if(metric!=='heart_rate'||days.length>31)throw new ApiError(422,13001,'小时统计仅支持31天以内的心率样本');
    const from=midnight(start,tz),until=dayBounds(end,tz).end,{rows,coverage}=await this.load(tx,id,from,until,scope),points=[];
    const heart=rows.filter(r=>r.metric===metric&&!r.invalid);
    for(let at=+from;at<+until;at+=3600000){
     const finish=Math.min(+until,at+3600000),samples=heart.filter(r=>+r.start>=at&&+r.start<finish);
     const bad=samples.some(r=>r.broken||!Number.isFinite(r.correctedValue??r.value)||(r.correctedValue??r.value)<=0);
     const status=!samples.length?'missing':bad?'incomparable':finish<=+now&&windowCovered(samples,coverage,metric,new Date(at),new Date(finish))?'available':'partial';
     points.push({at:new Date(at).toISOString(),status,...(samples.length&&!bad?{value:Math.round(samples.reduce((n,r)=>n+(r.correctedValue??r.value),0)/samples.length*10000)/10000}:{})});
    }
    return {metric,granularity,unit:UNITS[metric],aggregation:'sample_mean',points,baselines:await this.baselineRows(tx,id,tz,end,metric,now,scope)};
   }
   const data=await this.daily(tx,id,tz,days,now,scope),groups=new Map<string,typeof data>();
   for(const r of data){
    const at=granularity==='month'?r.day.slice(0,7)+'-01':granularity==='week'?addDays(r.day,-((new Date(r.day+'T00:00:00Z').getUTCDay()+6)%7)):r.day;
    groups.set(at,[...(groups.get(at)??[]),r]);
   }
   const points=[...groups].map(([at,list])=>{
    const aggregate=aggregateValues(metric,list.map(r=>r.values.find(v=>v.reading.metric===metric)!));
    if(granularity==='week'&&list.length<7||granularity==='month'&&list.length!==new Date(Date.UTC(Number(at.slice(0,4)),Number(at.slice(5,7)),0)).getUTCDate())if(aggregate.status==='available')aggregate.status='partial';
    return {at:midnight(at,tz).toISOString(),status:aggregate.status,...(aggregate.value!==undefined?{value:aggregate.value}:{})};
   });
   return {metric,granularity,unit:UNITS[metric],aggregation:granularity==='day'?'daily':aggregation(metric),points,baselines:await this.baselineRows(tx,id,tz,end,metric,now,scope)};
  }
 readings(token:string,metric:Metric,input:ListQuery){return this.read(token,(tx,id,tz)=>this.readingsInTransaction(tx,id,tz,metric,input));}
 async readingsInTransaction(tx:Tx,id:string,tz:string,metric:Metric,input:ListQuery,scope?:HealthSourceScope){
  const {start,end}=this.bounds(input,tz),cursor=this.cursor(input.cursor,{user:id,kind:'reading',metric,start:input.start_date,end:input.end_date,tz});
  const rows=await this.table(tx,metric).findMany({where:{source:{authorization:{user_id:id},...(scope?{authorization_id:scope.authorization_id}:{})},...(scope?{generation:scope.generation}:{}),AND:[this.window(metric,start,end),...(cursor.id?[{OR:[{measured_at:{lt:cursor.at}},{measured_at:cursor.at,id:{lt:cursor.id}}]}]:[])]},include:includeSource,orderBy:[{measured_at:'desc'},{id:'desc'}],take:input.limit+1});
  const map=await this.correctionMap(tx,id,rows),page=this.page(rows,input.limit,cursor.binding,r=>r.measured_at);
  return {...page,items:page.items.map(r=>{
   const o=this.observation(r,metric,map);
   return {id:r.id,start:r.measured_at.toISOString(),...(r.ends_at?{end:r.ends_at.toISOString()}:{}),value:{metric,unit:UNITS[metric],status:o.broken||!Number.isFinite(o.value)?'incomparable':'available',source:o.source,...(Number.isFinite(o.value)?{value:o.value}:{}),measured_at:r.measured_at.toISOString(),synced_at:r.synced_at.toISOString()},...(o.correctedValue!==undefined?{corrected_value:o.correctedValue}:{}),invalid:!!o.invalid,version:r.version};
  })};
 }
 private correctionView(r:health_record_corrections){return {id:r.id,record_id:r.record_id,metric:r.metric,kind:r.kind,...(r.value!==null?{value:Number(r.value)}:{}),...(r.note!==null?{note:r.note}:{}),revoked:!!r.revoked_at,version:r.version,current:r.is_current,record_version:r.record_version};}
 corrections(token:string,input:{limit:number;cursor?:string}){return this.read(token,async(tx,id)=>{
  const cursor=this.cursor(input.cursor,{user:id,kind:'correction'});
  const rows=await tx.health_record_corrections.findMany({where:{user_id:id,...(cursor.id?{OR:[{created_at:{lt:cursor.at}},{created_at:cursor.at,id:{lt:cursor.id}}]}:{})},orderBy:[{created_at:'desc'},{id:'desc'}],take:input.limit+1});
  const page=this.page(rows,input.limit,cursor.binding,r=>r.created_at);return {...page,items:page.items.map(r=>this.correctionView(r))};
 });}
 correction(token:string,id:string){return this.read(token,async(tx,user)=>{
  const row=await tx.health_record_corrections.findFirst({where:{id,user_id:user}});if(!row)return absent();return this.correctionView(row);
 });}
 private async invalidate(tx:Tx,id:string,metric?:Metric){
  await tx.health_daily_summaries.deleteMany({where:{user_id:id,...(metric?{metric}:{})}});
  await tx.health_baselines.deleteMany({where:{user_id:id,...(metric?{metric}:{})}});
 }
 correct(token:string,input:CorrectionInput,key:string){return this.write(token,'health.correction.create',key,input,async(tx,user)=>{
  const table=this.table(tx,input.metric),row=await table.findFirst({where:{id:input.record_id,source:{authorization:{user_id:user}}},include:includeSource});
  if(!row)return absent();if(row.version!==input.version||row.version>=2147483647)return badVersion();
  if(input.kind==='replace'&&(input.metric==='sleep_duration'||input.metric==='activity_duration')&&(!row.ends_at||input.value!>(+row.ends_at-+row.measured_at)/60000))throw new ApiError(422,13003,'订正时长超出记录区间或记录区间未知');
  if(row.current_correction_id){
   const previous=await tx.health_record_corrections.findFirst({where:{id:row.current_correction_id,user_id:user,source_id:row.source_id,metric:input.metric,record_id:row.id,is_current:true,revoked_at:null}});
   if(!previous)throw new ApiError(409,13002,'当前订正状态无法核验');if(previous.version>=2147483647)return badVersion();
   await tx.health_record_corrections.update({where:{id:previous.id},data:{is_current:false,version:{increment:1}}});
  }
  const next=await tx.health_record_corrections.create({data:{id:randomUUID(),user_id:user,source_id:row.source_id,metric:input.metric,record_id:row.id,generation:row.generation,kind:input.kind,value:input.value,note:input.note,record_version:row.version+1}});
  await table.update({where:{id:row.id},data:{current_correction_id:next.id,version:{increment:1}}});
  await this.invalidate(tx,user,input.metric);return {data:this.correctionView(next),resource:{kind:'health_correction',id:next.id}};
 });}
 revokeCorrection(token:string,id:string,version:number,key:string){return this.write(token,'health.correction.revoke',key,{id,version},async(tx,user)=>{
  const c=await tx.health_record_corrections.findFirst({where:{id,user_id:user}});if(!c)return absent();if(c.version!==version)return badVersion();
  if(c.revoked_at)return {data:this.correctionView(c),resource:{kind:'health_correction',id}};
  if(!c.is_current||!METRICS.includes(c.metric as Metric))throw new ApiError(409,13002,'历史订正已被替代，不能覆盖当前记录');
  const metric=c.metric as Metric,table=this.table(tx,metric),row=await table.findFirst({where:{id:c.record_id,source_id:c.source_id,source:{authorization:{user_id:user}}},include:includeSource});
  if(!row||row.current_correction_id!==c.id)throw new ApiError(409,13002,'原记录已变更或归档，不能恢复');
  if(row.version>=2147483647||c.version>=2147483647)return badVersion();
  await table.update({where:{id:row.id},data:{current_correction_id:null,version:{increment:1}}});
  const result=await tx.health_record_corrections.update({where:{id},data:{is_current:false,revoked_at:new Date(),version:{increment:1},record_version:row.version+1}});
  await this.invalidate(tx,user,metric);return {data:this.correctionView(result),resource:{kind:'health_correction',id}};
 });}
 async purgeImported(tx:Tx,input:{userId:string;authorizationId:string;throughGeneration:number}){
  if(!Number.isInteger(input.throughGeneration)||input.throughGeneration<0)throw new ApiError(503,12003,'清理范围无法验证');
  const authorization=await tx.external_authorizations.findFirst({where:{id:input.authorizationId,user_id:input.userId},select:{id:true}});
  if(!authorization)return;
  // Retained aggregates have no separable source lineage, including after all
  // detail sources have been archived. Invalidate only after checking ownership.
  await this.invalidate(tx,input.userId);
  const sources=await tx.health_data_sources.findMany({where:{authorization_id:input.authorizationId,authorization:{user_id:input.userId}},select:{id:true}}),ids=sources.map(s=>s.id);
  if(!ids.length)return;
  // Corrections survive raw-detail archival, so deletion cannot depend on raw IDs.
  const corrections=await tx.health_record_corrections.findMany({where:{user_id:input.userId,source_id:{in:ids},generation:{lte:input.throughGeneration}},select:{id:true}}),correctionIds=corrections.map(c=>c.id);
  if(correctionIds.length){
   await tx.idempotency_records.updateMany({where:{user_id:input.userId,resource_kind:'health_correction',resource_id:{in:correctionIds}},data:{result:{deleted:true}}});
   for(const metric of METRICS)await this.table(tx,metric).updateMany({where:{source_id:{in:ids},current_correction_id:{in:correctionIds}},data:{current_correction_id:null,version:{increment:1}}});
   await tx.health_record_corrections.deleteMany({where:{id:{in:correctionIds},user_id:input.userId}});
  }
  for(const metric of METRICS){
   const table=this.table(tx,metric),where={source_id:{in:ids},generation:{lte:input.throughGeneration}};
   await table.deleteMany({where});
  }
  await tx.health_data_sources.deleteMany({where:{id:{in:ids},sleep:{none:{}},heart_rate:{none:{}},steps:{none:{}},activities:{none:{}},corrections:{none:{}}}});
 }
}
