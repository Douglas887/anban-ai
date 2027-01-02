import {clearToolPreviews} from '../tools/invalidate';
import {PrismaClient,user_feedback} from '@prisma/client';
import {randomUUID} from 'node:crypto';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {Tx,Actor,missing,json} from '../calendar/access';
import {MemoryAccess,changed} from '../memory/access';
import {MemoryService} from '../memory/service';
import {Entry,entrySchema,analysisSchema} from './schemas';
export type FeedbackProvider={analyze(input:unknown,user:string,timezone:string):Promise<unknown>};
export class FeedbackService{
 readonly access:MemoryAccess;
 memoryJobs?:Pick<import('../ai/jobs').AiJobs,'conflicts'>;
 constructor(readonly db:PrismaClient,auth:AuthService,readonly memory:MemoryService,readonly clock=()=>new Date(),readonly provider?:FeedbackProvider){this.access=new MemoryAccess(db,auth,clock);}
 async own(tx:Tx,user:string,id:string){return await tx.user_feedback.findFirst({where:{id,user_id:user,deleted_at:null}})??missing();}
 async eligible(tx:Tx,user:string,r:user_feedback){return r.user_id===user&&!r.deleted_at&&r.allow_personalization&&(await tx.user_settings.findUnique({where:{user_id:user}}))?.feedback_use===true;}
 async view(tx:Tx,r:user_feedback){const tags=await tx.feedback_tag_relations.findMany({where:{feedback_id:r.id},orderBy:{tag_id:'asc'}}),a=await tx.feedback_analysis.findUnique({where:{feedback_id:r.id}});return {id:r.id,recommendation_id:r.recommendation_id,outcome:r.outcome,entry:{...(r.rating!==null?{rating:r.rating}:{}),...(r.text!==null?{text:r.text}:{}),...(tags.length?{tag_ids:tags.map(t=>t.tag_id)}:{}),allow_personalization:r.allow_personalization},version:r.version,...(a&&a.source_version===r.version&&await this.eligible(tx,r.user_id,r)?{analysis:{classification:a.classification,...(a.followup?{followup:a.followup}:{})}}:{})};}
 async invalidate(tx:Tx,user:string,id?:string){await clearToolPreviews(tx,user);
  await tx.users.update({where:{id:user},data:{feedback_version:{increment:1},feedback_forget_before:await this.access.historyBoundary(tx)}});
  await tx.feedback_analysis.deleteMany({where:{feedback:{user_id:user,...(id?{id}:{})}}});
  const cs=await tx.memory_candidates.findMany({where:{user_id:user,status:'pending',feedback_id:id??{not:null}}});for(const c of cs)await this.memory.clearCandidate(tx,c,'invalid');
  const indirect=await tx.memory_candidates.findMany({where:{user_id:user,status:'pending',source_message_id:{not:null}}});for(const c of indirect)if(!await this.memory.sourceValid(tx,user,c))await this.memory.clearCandidate(tx,c,'invalid');
  await tx.conversation_summaries.deleteMany({where:{conversation:{user_id:user}}});
  await tx.idempotency_records.updateMany({where:{user_id:user,operation:'activity.recommend'},data:{result:json({deleted:true})}});
  await tx.activity_recommendations.updateMany({where:{user_id:user,status:'recommended',feedback_version:{not:null},action:null},data:{status:'expired'}});
  if(id)await this.access.tombstone(tx,user,'feedback',id);
 }
 async entry(tx:Tx,value:Entry){const e=entrySchema.parse(value),ids=e.tag_ids??[];if(await tx.feedback_tags.count({where:{id:{in:ids}}})!==ids.length)throw new ApiError(400,90001,'Unknown feedback tag');return {rating:e.rating??null,text:e.text??null,allow_personalization:e.allow_personalization};}
 async setTags(tx:Tx,id:string,ids:string[]=[]){await tx.feedback_tag_relations.deleteMany({where:{feedback_id:id}});if(ids.length)await tx.feedback_tag_relations.createMany({data:ids.map(tag_id=>({feedback_id:id,tag_id}))});}
 async mutate(t:string,op:string,key:string,input:unknown,fn:(tx:Tx,user:string)=>Promise<{data:unknown;kind:string;id:string}>){
  let fresh=false;
  const result=await this.access.mutate(t,op,key,input,async()=>{},async(tx,user)=>{
   const receipt=await fn(tx,user);
   fresh=true;
   return receipt;
  });
  // Save first. Replays return the original receipt. Analysis is optional and version guarded.
  if(fresh&&this.provider&&op!=='feedback.delete'&&result&&typeof result==='object'&&!Array.isArray(result)){
   const row=result as {entry?:Entry;version?:number;id?:string};
   if(row.entry?.allow_personalization&&row.id&&row.version){
    try{await this.analyze(await this.access.auth.authorize(t),row.id,row.version);}
    catch(error){if(!(error instanceof ApiError&&error.code===16001))console.warn('Feedback analysis unavailable');}
   }
  }
  return result;}
 create(t:string,kind:'action'|'recommendation',id:string,input:Entry,key:string){return this.mutate(t,'feedback.create',key,{kind,id,input},async(tx,user)=>{
  let rec:string,outcome:string,activity:string|null=null;
  if(kind==='action'){const a=await tx.user_activities.findFirst({where:{id,user_id:user}})??missing();if(!['completed','cancelled'].includes(a.status))return changed();rec=a.recommendation_id;outcome=a.status;activity=a.id;}else{const r=await tx.activity_recommendations.findFirst({where:{id,user_id:user}})??missing();if(r.status!=='skipped')return changed();rec=r.id;outcome='skipped';}
  const old=await tx.user_feedback.findUnique({where:{recommendation_id:rec}});if(old&&!old.deleted_at)return changed();if(old&&old.version>=2147483647)return changed();const entry=await this.entry(tx,input);
  const r=old?await tx.user_feedback.update({where:{id:old.id},data:{...entry,activity_id:activity,outcome,deleted_at:null,version:{increment:1},created_at:this.clock()}}):await tx.user_feedback.create({data:{id:randomUUID(),user_id:user,recommendation_id:rec,activity_id:activity,outcome,...entry,created_at:this.clock()}});
  await this.setTags(tx,r.id,input.tag_ids);await this.invalidate(tx,user,r.id);return {data:await this.view(tx,r),kind:'feedback',id:r.id};
 });}
 update(t:string,id:string,input:{version:number;entry:Entry},key:string){return this.mutate(t,'feedback.update',key,{id,...input},async(tx,user)=>{const old=await this.own(tx,user,id);this.memory.version(old.version,input.version);const data=await this.entry(tx,input.entry);await this.invalidate(tx,user,id);const r=await tx.user_feedback.update({where:{id},data:{...data,version:{increment:1}}});await this.setTags(tx,id,input.entry.tag_ids);return {data:await this.view(tx,r),kind:'feedback',id};});}
 delete(t:string,id:string,version:number,key:string){return this.mutate(t,'feedback.delete',key,{id,version},async(tx,user)=>{const old=await this.own(tx,user,id);this.memory.version(old.version,version);await this.invalidate(tx,user,id);await this.setTags(tx,id);await tx.user_feedback.update({where:{id},data:{rating:null,text:null,allow_personalization:false,deleted_at:this.clock(),version:{increment:1}}});return {data:{changed:true},kind:'feedback',id};});}
 tags(t:string){return this.access.read(t,tx=>tx.feedback_tags.findMany({select:{id:true,name:true},orderBy:{id:'asc'}}));}
 history(t:string,q:{limit:number;cursor?:string}){return this.access.read(t,async(tx,user)=>{const c=q.cursor?await this.own(tx,user,q.cursor):null;const rows=await tx.user_feedback.findMany({where:{user_id:user,deleted_at:null,...(c?{AND:[{OR:[{created_at:{lt:c.created_at}},{created_at:c.created_at,id:{lt:c.id}}]}]}:{})},orderBy:[{created_at:'desc'},{id:'desc'}],take:q.limit+1});return {items:await Promise.all(rows.slice(0,q.limit).map(r=>this.view(tx,r))),has_more:rows.length>q.limit,...(rows.length>q.limit?{next_cursor:rows[q.limit-1].id}:{})};});}
 // Only fixed catalog labels cross the activity boundary. Recheck both grants and the
 // exact source revision even though the user may retain a separately confirmed memory.
 async activityInterests(tx:Tx,user:string){
  const enabled=(await tx.user_settings.findUnique({where:{user_id:user}}))?.feedback_use;
  if(!enabled)return;
  const snapshot=await this.memory.snapshot(tx,user);
  const labels=new Map([['喜欢阅读','阅读'],['喜欢室内阅读','阅读'],['喜欢摄影','摄影'],
   ['喜欢音乐','音乐'],['喜欢绘画','绘画'],['喜欢写作','写作']]);
  const interests=snapshot.memories.filter(m=>m.source==='feedback'&&m.category==='interest'&&labels.has(m.content));
  if(!interests.length)return;
  const links=await tx.memory_candidates.findMany({
   where:{user_id:user,status:'confirmed',confirmed_memory_id:{in:interests.map(m=>m.id)},
    feedback:{user_id:user,deleted_at:null,allow_personalization:true}},
   select:{confirmed_memory_id:true,source_version:true,feedback:{select:{version:true}}},
  });
  const valid=new Set(links.filter(link=>link.source_version===link.feedback?.version).map(link=>link.confirmed_memory_id));
  const topics=[...new Set(interests.filter(m=>valid.has(m.id)).map(m=>labels.get(m.content)!))];
  if(!topics.length)return;
  const {feedback_version}=await tx.users.findUniqueOrThrow({where:{id:user},select:{feedback_version:true}});
  return {topics,feedback_version,version:snapshot.version,valid_until:snapshot.valid_until};
 }
 async snapshot(tx:Tx,user:string,forActivity=false){const u=await tx.users.findUniqueOrThrow({where:{id:user}}),enabled=(await tx.user_settings.findUnique({where:{user_id:user}}))?.feedback_use===true;const rows=enabled?await tx.user_feedback.findMany({where:{user_id:user,deleted_at:null,allow_personalization:true},orderBy:[{created_at:'desc'},{id:'desc'}],take:20}):[];return {version:u.feedback_version,enabled,ranking:enabled&&forActivity?await this.activityInterests(tx,user):undefined,records:await Promise.all(rows.map(r=>this.view(tx,r)))};}
 async verify(tx:Tx,user:string,version:number,enabled:boolean){const u=await tx.users.findUniqueOrThrow({where:{id:user}}),s=await tx.user_settings.findUnique({where:{user_id:user}});if(u.feedback_version!==version||(s?.feedback_use===true)!==enabled)return changed();}
 async analyze(actor:Actor,id:string,version:number,provider=this.provider){
  const prepare=async(tx:Tx)=>{const r=await this.own(tx,actor.id,id);if(r.version!==version||!await this.eligible(tx,actor.id,r))return changed();return r;};
  const initial=await this.access.user(actor.id,async tx=>{const r=await prepare(tx),cached=await tx.feedback_analysis.findUnique({where:{feedback_id:id}}),u=await tx.users.findUniqueOrThrow({where:{id:actor.id}});return {input:await this.view(tx,r),cached:cached?.source_version===version,timezone:(await tx.user_settings.findUnique({where:{user_id:actor.id}}))?.timezone??'Asia/Shanghai',revision:u.feedback_version};},actor);
  if(initial.cached)return initial.input;if(!provider)throw new ApiError(503,20001,'AI feedback analyzer not installed');const parsed=analysisSchema.safeParse(await provider.analyze(initial.input,actor.id,initial.timezone));if(!parsed.success)throw new ApiError(502,20003,'Invalid feedback analysis');const result=parsed.data;
  let target:{target_id:string;target_version:number}|undefined;
  let snapshot:Awaited<ReturnType<MemoryService['snapshot']>>|undefined;
  let suggest=!!result.suggestion;
  if(this.memoryJobs&&result.suggestion){
   snapshot=await this.access.user(actor.id,async tx=>{
    await prepare(tx);
    const current=await tx.users.findUniqueOrThrow({where:{id:actor.id}});
    if(current.feedback_version!==initial.revision)return changed();
    return this.memory.snapshot(tx,actor.id);
   },actor);
   try{
    const matches=await this.memoryJobs.conflicts(actor.id,initial.timezone,result.suggestion,snapshot.memories,AbortSignal.timeout(5000));
    if(matches.length>1)suggest=false;
    else target=matches[0];
   }catch{suggest=false;}
  }
  return this.access.user(actor.id,async tx=>{
   const r=await prepare(tx),u=await tx.users.findUniqueOrThrow({where:{id:actor.id}});
   if(u.feedback_version!==initial.revision)return changed();
   if(snapshot)await this.memory.verifyGeneration(tx,actor.id,snapshot.version,snapshot.valid_until);
   const old=await tx.feedback_analysis.findUnique({where:{feedback_id:id}});if(old)return this.view(tx,r);await tx.feedback_analysis.create({data:{id:randomUUID(),feedback_id:id,source_version:version,classification:result.class,followup:result.followup}});if(suggest&&result.suggestion)await this.memory.proposeForFeedbackInTransaction(tx,actor,r,result.suggestion,target);return this.view(tx,r);},actor);
 }
}
