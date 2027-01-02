import {FeedbackService} from '../feedback/service';
import {PrismaClient,activity_recommendations} from '@prisma/client';
import {randomUUID,createHash} from 'node:crypto';
import {AuthService} from '../auth/service';
import {CalendarService} from '../calendar/service';
import {CalendarAccess,Tx,missing,json,canonical} from '../calendar/access';
import {ApiError} from '../auth/store';
import {Filters,filtersSchema} from './schemas';
import {direction,matches,templateView} from './catalog';
export const changed=():never=>{throw new ApiError(409,90004,'行动状态或版本已变更');};
export interface ActivityProvider{recommend(input:Filters,context:{userId:string;feedback:unknown[];topics?:string[]}):Promise<Array<{template_id:string;direction:'familiar'|'related'|'discovery';rationale:string}>>;}
export class ActivityRecommendations{
 readonly access:CalendarAccess;
 constructor(readonly db:PrismaClient,auth:AuthService,readonly calendar:CalendarService,readonly clock=()=>new Date(),readonly provider?:ActivityProvider,readonly feedback?:FeedbackService){this.access=new CalendarAccess(db,auth);}
 page<T>(items:T[],total:number,q:{page:number;page_size:number}){return {items,total,...q,total_pages:Math.ceil(total/q.page_size)};}
 categories(t:string){return this.access.read(t,tx=>tx.activity_categories.findMany({select:{id:true,name:true},orderBy:{id:'asc'}}));}
 templates(t:string,q:{category_id?:string;page:number;page_size:number}){return this.access.read(t,async tx=>{const where={enabled:true,...(q.category_id?{category_id:q.category_id}:{})};return this.page((await tx.activity_templates.findMany({where,orderBy:{id:'asc'},take:q.page_size,skip:(q.page-1)*q.page_size})).map(templateView),await tx.activity_templates.count({where}),{page:q.page,page_size:q.page_size});});}
 recView(r:activity_recommendations){return {id:r.id,activity:r.snapshot,status:r.status==='recommended'&&+r.expires_at<=+this.clock()?'expired':r.status,expires_at:r.expires_at.toISOString()};}
 async ownRec(tx:Tx,user:string,id:string){return await tx.activity_recommendations.findFirst({where:{id,user_id:user}})??missing();}
 valid(r:activity_recommendations){if(r.status!=='recommended'||+r.expires_at<=+this.clock())changed();}
 async recommend(t:string,input:Filters,key:string){const f=filtersSchema.parse(input);const digest=createHash('sha256').update(canonical(f)).digest('hex');const cached=await this.access.read(t,async(tx,user)=>{const old=await tx.idempotency_records.findUnique({where:{user_id_operation_idem_key:{user_id:user,operation:'activity.recommend',idem_key:key}}});if(old&&((old.result as any)?.deleted||old.request_digest!==digest||+old.expires_at<=Date.now()))throw new ApiError(409,90002,'幂等标识已使用或过期');return old?{result:old.result}:null;});if(cached)return cached.result;let feedbackSnapshot:Awaited<ReturnType<FeedbackService['snapshot']>>|undefined;let proposals:Awaited<ReturnType<ActivityProvider['recommend']>>|undefined;if(f.description){if(!this.provider)throw new ApiError(503,20001,'AI推荐服务尚未接入，请使用结构化条件浏览模板');const actor=await this.access.auth.authorize(t);if(this.feedback)feedbackSnapshot=await this.access.user(actor.id,tx=>this.feedback!.snapshot(tx,actor.id,f.interests===undefined),actor);proposals=await this.provider.recommend(f,{userId:actor.id,feedback:feedbackSnapshot?.records??[],topics:feedbackSnapshot?.ranking?.topics});if(!Array.isArray(proposals)||proposals.length>5)throw new ApiError(503,20001,'推荐服务返回无效结果');}
 return this.access.write(t,'activity.recommend',key,f,async(tx,user)=>{if(feedbackSnapshot)await this.feedback!.verify(tx,user,feedbackSnapshot.version,feedbackSnapshot.enabled);
 const ranking=feedbackSnapshot?feedbackSnapshot.ranking:
  f.interests===undefined?await this.feedback?.activityInterests(tx,user):undefined;
 if(feedbackSnapshot&&ranking)await this.feedback!.memory.verifyGeneration(tx,user,ranking.version,ranking.valid_until);
 const selected=await tx.user_interests.findMany({where:{user_id:user},include:{interest:true}}),interests=f.interests??selected.flatMap(x=>[x.interest_id??'',x.interest?.name??x.custom_name??'']);
 if(ranking)interests.push(...ranking.topics);
 const templates=(await tx.activity_templates.findMany({where:{enabled:true},orderBy:{id:'asc'}})).filter(x=>matches(x,f));
 const priority:Record<string,number>={familiar:0,related:1,discovery:2};
 let entries=templates.map(t=>{
  const match=direction(t.category_id,interests);
  const time=f.available_minutes?('你有'+f.available_minutes+'分钟，这项活动需要'+t.duration_min+'分钟。'):('这项活动需要'+t.duration_min+'分钟。');
  const reason=match==='familiar'?'和你的兴趣相符。':match==='related'?'可以从熟悉的兴趣试试相近的方向。':'';
  return {t,direction:match,rationale:time+reason};
 }).filter(x=>f.explore_new!==false||x.direction!=='discovery')
  .sort((a,b)=>priority[a.direction]-priority[b.direction]);
 if(proposals){entries=proposals.map(p=>{const template=templates.find(x=>x.id===p.template_id);if(!template||f.explore_new===false&&p.direction==='discovery'||!['familiar','related','discovery'].includes(p.direction)||p.direction!==direction(template.category_id,interests)||typeof p.rationale!=='string'||!p.rationale.trim()||p.rationale.length>2000)throw new ApiError(503,20001,'推荐服务返回无效结果');return {t:template,direction:p.direction,rationale:p.rationale};});if(new Set(entries.map(x=>x.t.id)).size!==entries.length)throw new ApiError(503,20001,'推荐服务返回重复模板');}
 const out=[];for(const e of entries.slice(0,5)){const c=e.t.constraints as any,snapshot={title:e.t.title,instructions:e.t.instructions,duration_minutes:e.t.duration_min,rationale:e.rationale,category_id:e.t.category_id,direction:e.direction,intensity:c.intensity,scene:c.location,materials:c.materials??[]};const r=await tx.activity_recommendations.create({data:{...(ranking?{feedback_version:ranking.feedback_version}:feedbackSnapshot?.records.length?{feedback_version:feedbackSnapshot.version}:{}),id:randomUUID(),user_id:user,template_id:e.t.id,catalog_version:e.t.catalog_version,category_id:e.t.category_id,title:e.t.title,instructions:e.t.instructions,rationale:e.rationale,duration_min:e.t.duration_min,direction:e.direction,expires_at:new Date(+this.clock()+86400000),snapshot:json(snapshot)}});out.push(this.recView(r));}return out;});}
 skip(t:string,id:string,key:string){return this.access.write(t,'activity.skip',key,{id},async(tx,user)=>{const r=await this.ownRec(tx,user,id);this.valid(r);return this.recView(await tx.activity_recommendations.update({where:{id},data:{status:'skipped'}}));});}
 favorite(t:string,id:string,key:string){return this.access.write(t,'activity.favorite',key,{id},async(tx,user)=>{const r=await this.ownRec(tx,user,id);const old=await tx.activity_favorites.findUnique({where:{user_id_recommendation_id:{user_id:user,recommendation_id:id}}});const row=old??await tx.activity_favorites.create({data:{id:randomUUID(),user_id:user,recommendation_id:id}});return {id:row.id,recommendation_id:id,recommendation:this.recView(r)};});}
 favorites(t:string,q:{page:number;page_size:number}){return this.access.read(t,async(tx,user)=>this.page((await tx.activity_favorites.findMany({where:{user_id:user},include:{recommendation:true},orderBy:{id:'asc'},take:q.page_size,skip:(q.page-1)*q.page_size})).map(r=>({id:r.id,recommendation_id:r.recommendation_id,recommendation:this.recView(r.recommendation)})),await tx.activity_favorites.count({where:{user_id:user}}),q));}
 removeFavorite(t:string,id:string,key:string){return this.access.write(t,'activity.unfavorite',key,{id},async(tx,user)=>{const r=await tx.activity_favorites.findFirst({where:{id,user_id:user}})??missing();await tx.activity_favorites.delete({where:{id:r.id}});return {changed:true};});}
}
