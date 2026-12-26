import {chatScope,activityRequest,nicknameRequest,calendarRequest} from './chat-scope';
import {clearToolPreviews} from './invalidate';
import {ai_tool_grants} from '@prisma/client';
import {randomUUID,createHash} from 'node:crypto';
import {ApiError} from '../auth/store';
import {Tx,canonical,json} from '../calendar/access';
import {ChatService} from '../chat/service';
import {ToolsConfig} from './config';
import {TaskScope,scopeSchema,verifyCredentials,denied,invalid} from './auth';
import {registry,availableTools,info} from './registry';
import {ToolQueries} from './queries';
import {ToolPreviews} from './previews';
import {calendarDays,addDays} from '../health/time';
type Task=Awaited<ReturnType<ChatService['rawTask']>>;
const digest=(v:unknown)=>createHash('sha256').update(canonical(v)).digest('hex');
const conflict=():never=>{throw new ApiError(409,20003,'工具调用或授权范围已变更');};
export class ToolsService{
 readonly previews:ToolPreviews;
 constructor(readonly config:ToolsConfig,readonly chat:ChatService,readonly queries:ToolQueries){this.previews=new ToolPreviews(queries);}
 scopeOf(g:ai_tool_grants):TaskScope{return scopeSchema.parse({tools:g.tools,metrics:g.metrics,allow_details:g.allow_details,memory_ids:g.memory_ids,...(g.start_date?{start_date:g.start_date,end_date:g.end_date}:{}),...(g.authorization_id?{authorization_id:g.authorization_id,authorization_generation:g.authorization_generation}:{})});}
 private normalize(scope:unknown){const r=scopeSchema.safeParse(scope);if(!r.success)return invalid();const s=r.data;for(const k of ['tools','metrics','memory_ids'] as const)s[k]=[...new Set(s[k])].sort() as never;if(s.tools.some(n=>!registry.has(n as any)))return invalid();if(!!s.start_date!==!!s.end_date)return invalid();if(s.start_date)try{calendarDays(s.start_date,s.end_date!);}catch{return invalid();}if(!!s.authorization_id!==(s.authorization_generation!==undefined))return invalid();return s;}
 // Trusted in-process API only. No controller exposes scope registration.
 async registerTaskGrant(task_id:string,attempt:number,scope:unknown={}){
  const scopeValue=this.normalize(scope),authority=await this.chat.aiAuthority(task_id,attempt);
  return this.chat.access.user(authority.sub,async tx=>{
   const task=await this.chat.rawTask(tx,authority.sub,task_id);await this.chat.verifyTask(tx,authority.sub,task);this.running(task,attempt);
   const old=await tx.ai_tool_grants.findUnique({where:{task_id_attempt:{task_id,attempt}}});
   if(old){if(old.revoked_at||+old.expires_at<=Date.now()||old.scope_digest!==digest(scopeValue))return conflict();return old;}
   const authorizationScopesDigest=await this.healthScope(tx,authority.sub,scopeValue);
   const session=await tx.user_sessions.findUniqueOrThrow({where:{id:task.requested_session_id}});
   return tx.ai_tool_grants.create({data:{id:randomUUID(),task_id,user_id:authority.sub,attempt,tools:scopeValue.tools,metrics:scopeValue.metrics,memory_ids:scopeValue.memory_ids,start_date:scopeValue.start_date,end_date:scopeValue.end_date,allow_details:scopeValue.allow_details,authorization_id:scopeValue.authorization_id,authorization_generation:scopeValue.authorization_generation,authorization_scopes_digest:authorizationScopesDigest,scope_digest:digest(scopeValue),expires_at:new Date(Math.min(Date.now()+120000,+session.expires_at,+session.absolute_expires_at,+task.lease_until!))}});
  });
 }
 private running(task:Task,attempt=task.attempt){if(task.state!=='running'||task.attempt!==attempt||attempt<=0||!task.lease_until||+task.lease_until<=Date.now())return denied();}
 private async healthScope(tx:Tx,user:string,s:TaskScope){if(!s.tools.some(n=>['get_health_overview','get_health_trends','get_health_baselines'].includes(n)))return;if(!s.metrics.length||!s.authorization_id||s.authorization_generation===undefined)return denied();const a=await tx.external_authorizations.findFirst({where:{id:s.authorization_id,user_id:user,provider:'huawei',status:'active',generation:s.authorization_generation,revoked_at:null}});if(!a)return denied();return digest(a.scopes);}
 // Pure scope check: deliberately never calls chat.verifyTask (which calls us).
 // source allows completed cards to outlive the short HTTP grant, but not revocation.
 async verifyTaskScope(tx:Tx,user:string,task:Task,phase:'generation'|'http'|'source'='generation'){
  const g=await tx.ai_tool_grants.findUnique({where:{task_id_attempt:{task_id:task.id,attempt:task.attempt}}});
  if(!g)return undefined;
  if(g.user_id!==user||g.revoked_at)return denied();
  if(phase==='http'||task.state!=='completed'){if(+g.expires_at<=Date.now())return denied();this.running(task);}
  else if(phase!=='source'&&task.state!=='completed')return denied();
  const s=this.scopeOf(g);if(g.scope_digest!==digest(s))return denied();if((await this.healthScope(tx,user,s)??null)!==g.authorization_scopes_digest)return denied();return g;
 }
 // Resolve references from the current conversation, never from model output.
 private async references(tx:Tx,user:string,task:Task,s:TaskScope):Promise<{activity_reference?:{id:string;minutes:number};semester_id?:string}>{
  const text=task.input.body?.trim()??'';
  if(s.tools.includes('preview_activity_schedule')&&activityRequest.test(text)){
   const previous=await tx.messages.findFirst({
    where:{conversation_id:task.conversation_id,sender:'user',deleted_at:null,seq:{lt:task.input.seq}},
    orderBy:{seq:'desc'},select:{id:true}
   });
   if(!previous)return {};
   const cards=await tx.activity_recommendations.findMany({
    where:{user_id:user,message:{parent_message_id:previous.id,conversation_id:task.conversation_id,
     status:'completed',deleted_at:null,is_selected:true}},
    take:2,include:{action:true}
   });
   if(cards.length!==1)return {};
   const [card]=cards;
   if(card.action){
    if(card.action.status!=='accepted'||card.action.started_at||card.action.planned_event_id)return {};
   }else if(card.status!=='recommended'||+card.expires_at<=Date.now())return {};
   return {activity_reference:{id:card.id,minutes:card.action?.planned_min??card.duration_min}};
  }
  if(s.tools.includes('get_timetable')&&calendarRequest.test(text)&&s.start_date){
   const date=s.start_date;
   const terms=(await this.queries.calendar.allTerms(tx,user)).filter(t=>
    date>=t.details.starts_on&&date<addDays(t.details.starts_on,7*t.details.weeks));
   if(terms.length===1)return {semester_id:terms[0].id};
  }
  return {};
 }
 async chatAuthority(task_id:string,attempt:number,enableCatalog=false,enableContext=false,enablePreviews=false){
  const authority=await this.chat.aiAuthority(task_id,attempt);
  let grant=await this.readTaskGrant(task_id,attempt);
  if(!grant&&(enableCatalog||enableContext)){
   const scope=enableContext?await this.chat.access.user(authority.sub,async tx=>{
    const task=await this.chat.rawTask(tx,authority.sub,task_id);
    this.running(task,attempt);
    await this.chat.verifyTask(tx,authority.sub,task);
    const settings=await tx.user_settings.findUnique({where:{user_id:authority.sub}});
    return chatScope(task.input.body??'',this.chat.clock(),settings?.timezone??'Asia/Shanghai',enableCatalog,enablePreviews,settings?.feedback_use===true);
   }):{tools:['get_activity_templates']};
   if(scope.tools.length)grant=await this.registerTaskGrant(task_id,attempt,scope);
  }
  if(!grant)return authority;
  const scope=this.scopeOf(grant);
  const refs=scope.tools.some(t=>t==='preview_activity_schedule'||t==='get_timetable')
   ?await this.chat.access.user(authority.sub,async tx=>{
     const task=await this.chat.rawTask(tx,authority.sub,task_id);
     this.running(task,attempt);
     await this.chat.verifyTask(tx,authority.sub,task);
     return this.references(tx,authority.sub,task,scope);
    }):{};
  return {...authority,...refs,scope,expires_at:Math.min(authority.expires_at,+grant.expires_at)};
 }
 async readTaskGrant(task_id:string,attempt:number){const a=await this.chat.aiAuthority(task_id,attempt);return this.chat.access.user(a.sub,async tx=>{const t=await this.chat.rawTask(tx,a.sub,task_id);await this.chat.verifyTask(tx,a.sub,t);return this.verifyTaskScope(tx,a.sub,t,'http');});}
 async revokeTaskGrant(task_id:string,attempt:number){const owner=await this.chat.db.ai_generation_tasks.findUnique({where:{id:task_id},select:{conversation:{select:{user_id:true}}}});if(!owner)return denied();return this.chat.access.user(owner.conversation.user_id,async tx=>{const rows=await tx.ai_tool_previews.findMany({where:{grant:{task_id,attempt},status:'pending'},select:{id:true}});await clearToolPreviews(tx,owner.conversation.user_id,rows.map(r=>r.id));return tx.ai_tool_grants.updateMany({where:{task_id,attempt,revoked_at:null},data:{revoked_at:new Date()}});});}
 private async authorized<T>(authorization:string|undefined,grant:string|undefined,fn:(tx:Tx,user:string,g:ai_tool_grants,s:TaskScope,task:Task)=>Promise<T>){
  const c=await verifyCredentials(this.config,authorization,grant);
  return this.chat.access.user(c.sub,async tx=>{
   let task:Task;try{task=await this.chat.rawTask(tx,c.sub,c.task_id);this.running(task,c.grant_version);await this.chat.verifyTask(tx,c.sub,task);}catch{return denied();}
   const g=await this.verifyTaskScope(tx,c.sub,task,'http');if(!g||g.attempt!==c.grant_version||c.exp*1000>+g.expires_at||c.exp*1000>+task.lease_until!||canonical(c.scope)!==canonical(this.scopeOf(g)))return denied();
   const session=await tx.user_sessions.findUniqueOrThrow({where:{id:task.requested_session_id}});
   if(c.exp*1000>+session.expires_at||c.exp*1000>+session.absolute_expires_at)return denied();
   return fn(tx,c.sub,g,c.scope,task);
  });
 }
 list(authorization:string|undefined,grant:string|undefined){return this.authorized(authorization,grant,async(_tx,_user,_g,s)=>({tools:availableTools.filter(t=>s.tools.includes(t.name)).map(info),protocol_version:'1.0'}));}
 definition(authorization:string|undefined,grant:string|undefined,name:string){return this.authorized(authorization,grant,async(_tx,_user,_g,s)=>{const t=this.allowed(name,s);return info(t);});}
 private allowed(name:string,s:TaskScope){const t=registry.get(name as any);if(!t?.implemented)return invalid();if(!s.tools.includes(name))return denied();return t;}
 invoke(authorization:string|undefined,grant:string|undefined,value:unknown){return this.authorized(authorization,grant,async(tx,user,g,s,task)=>{
  if(!value||typeof value!=='object'||Array.isArray(value))return invalid();const v=value as any;if(Object.keys(v).some(k=>!['tool_name','call_id','arguments'].includes(k))||typeof v.tool_name!=='string'||typeof v.call_id!=='string'||!v.call_id.length||v.call_id.length>128)return invalid();
  const t=this.allowed(v.tool_name,s),args=t.input.safeParse(v.arguments);if(!args.success)return invalid();
  const text=task.input.body?.trim()??'';
  if(v.tool_name==='preview_activity_schedule'&&activityRequest.test(text)){
   const ref=(await this.references(tx,user,task,s)).activity_reference;
   const a=v.arguments;
   if(!ref||ref.id!==a.recommendation_id||Date.parse(a.end)-Date.parse(a.start)!==ref.minutes*60000)return denied();
  }
  if(v.tool_name==='get_timetable'&&calendarRequest.test(text)){
   const ref=await this.references(tx,user,task,s);
   if(!ref.semester_id||ref.semester_id!==v.arguments.semester_id)return denied();
  }
  const hash=digest({tool_name:v.tool_name,arguments:args.data}),old=await tx.ai_tool_calls.findUnique({where:{grant_id_call_id:{grant_id:g.id,call_id:v.call_id}}});
  if(old&&(old.tool_name!==v.tool_name||old.input_digest!==hash))return conflict();
  if(!old&&await tx.ai_tool_calls.count({where:{grant_id:g.id}})>=100)throw new ApiError(429,20003,'工具调用次数已达上限');
  const call=old??await tx.ai_tool_calls.create({data:{id:randomUUID(),grant_id:g.id,call_id:v.call_id,tool_name:v.tool_name,input_digest:hash}});
  const result=v.tool_name.startsWith('preview_')?await this.previews.create(tx,user,g,call.id,v.tool_name,args.data,s,hash):await this.queries.run(tx,user,v.tool_name,args.data,s),output=t.output.safeParse(result);if(!output.success)throw new ApiError(503,20003,'工具结果不符合契约');
  if(v.tool_name==='get_user_profile'&&nicknameRequest.test(text)){
   const {nickname}=output.data as {nickname?:string};
   return {tool_name:v.tool_name,call_id:v.call_id,result:nickname?{nickname}:{}};
  }
  return {tool_name:v.tool_name,call_id:v.call_id,result:json(output.data)};
 });}
}
