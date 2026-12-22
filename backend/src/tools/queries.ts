import {courseDay} from '../calendar/engine';
import {Tx} from '../calendar/access';
import {HealthService} from '../health/service';
import {ProfileService} from '../profiles/service';
import {CalendarService} from '../calendar/service';
import {ActivityService} from '../activity/service';
import {MemoryService} from '../memory/service';
import {FeedbackService} from '../feedback/service';
import {templateView} from '../activity/catalog';
import {TaskScope,denied,invalid} from './auth';
import {addDays,calendarDays,dayBounds,localDay,midnight} from '../health/time';
export class ToolQueries{
 constructor(readonly profiles:ProfileService,readonly health:HealthService,readonly calendar:CalendarService,readonly activity:ActivityService,readonly memory:MemoryService,readonly feedback:FeedbackService){}
 async run(tx:Tx,user:string,name:string,a:any,s:TaskScope){
  const tz=(await tx.user_settings.findUnique({where:{user_id:user}}))?.timezone??'Asia/Shanghai';
  const checkDate=(start:string,end=start)=>{if(!s.start_date||!s.end_date||start<s.start_date||end>s.end_date)return denied();try{calendarDays(start,end);}catch{return invalid();}};
  // Authorize full source intervals, never clip an original interval/value.
  const checkInterval=(start:string,end:string|undefined,timezone=tz)=>{
   if(!s.start_date||!s.end_date)return denied();
   const from=+midnight(s.start_date,timezone),until=+dayBounds(s.end_date,timezone).end,at=Date.parse(start),finish=end===undefined?at:Date.parse(end);
   if(!Number.isFinite(at)||!Number.isFinite(finish)||at<from||at>=until||finish>until||finish<at)return denied();
  };
  const checkBaseline=(anchor:string)=>checkDate(addDays(anchor,-30),addDays(anchor,-1));
  const healthScope=s.authorization_id?{authorization_id:s.authorization_id,generation:s.authorization_generation!}:undefined;
  const date=a.date??localDay(new Date(),tz);
  const detail=['get_manual_records','get_timetable','get_personal_events','get_activity_history','get_feedback_history'].includes(name)||a.include_details===true;
  if(detail&&!s.allow_details)return denied();
  if(a.start_date)checkDate(a.start_date,a.end_date);
  if(['get_health_overview','get_health_baselines','get_free_time'].includes(name))checkDate(date);
  if(a.metric&&!s.metrics.includes(a.metric))return denied();
  if((a.limit??20)>100||(a.page_size??20)>100||(a.page??1)>100000)return invalid();
  switch(name){
   case 'get_user_profile':return this.profiles.profile(tx,user);
   case 'get_user_preferences':return {interests:await this.profiles.selected(tx,user,'interests'),goals:await this.profiles.selected(tx,user,'goals')};
   case 'get_health_overview':{const r=await this.health.overviewInTransaction(tx,user,tz,date,healthScope);return {...r,values:r.values.filter(v=>s.metrics.includes(v.metric))};}
   case 'get_health_baselines':checkBaseline(date);return this.health.baselineRows(tx,user,tz,date,a.metric,new Date(),healthScope);
   case 'get_health_trends':{
    checkBaseline(a.end_date);
    const {aggregation,...trend}=await this.health.trendsInTransaction(tx,user,tz,{...a,granularity:a.granularity??'auto'},healthScope);
    if(!a.include_details)return {trend};
    const details=await this.health.readingsInTransaction(tx,user,tz,a.metric,{...a,limit:a.limit??20},healthScope);
    for(const r of details.items)checkInterval(r.start,r.end);
    return {trend,details};
   }
   case 'get_manual_records':return this.health.manualListInTransaction(tx,user,tz,{...a,limit:a.limit??20});
   case 'get_timetable':{
    const term=(await this.calendar.allTerms(tx,user)).find(t=>t.id===a.semester_id);if(!term)return denied();
    const within=(d:string)=>d>=a.start_date&&d<=a.end_date,termTz=term.details.timezone;
    const queryFrom=+midnight(a.start_date,termTz),queryUntil=+dayBounds(a.end_date,termTz).end;
    const relevant=term.exceptions.filter(e=>(e.original_day&&within(e.original_day))||(e.start&&e.end&&Date.parse(e.start)<queryUntil&&Date.parse(e.end)>queryFrom));
    for(const e of relevant){if(e.original_day)checkDate(e.original_day);if(e.start||e.end){if(!e.start||!e.end)return denied();checkInterval(e.start,e.end,termTz);}}
    const courses=term.courses.map(c=>{
     const refs=relevant.filter(e=>e.course_id===c.id);
     const selected=(d:string)=>within(d)||refs.some(e=>e.original_day===d);
     let times=c.course.times.map(t=>({...t,weeks:t.weeks.filter(w=>selected(courseDay(term.details,t,w)))})).filter(t=>t.weeks.length);
     // Added occurrences may have no original day. Retain their real linked
     // course only when at least one existing schedule is also fully granted.
     if(refs.length&&!times.length)times=c.course.times.map(t=>({...t,weeks:t.weeks.filter(w=>{const d=courseDay(term.details,t,w);return !!s.start_date&&!!s.end_date&&d>=s.start_date&&d<=s.end_date;} )})).filter(t=>t.weeks.length);
     if(refs.length&&!times.length)return denied();
     return {...c,course:{...c.course,times}};
    }).filter(c=>c.course.times.length);
    if(relevant.some(e=>!courses.some(c=>c.id===e.course_id)))return denied();
    const exceptions=relevant.map(({schedule_index,...e})=>e);
    return {semester_id:term.id,version:term.version,courses,exceptions};
   }
   case 'get_personal_events':return (await this.calendar.eventsInTransaction(tx,user,a)).map(({occurrence_date,...e})=>{checkInterval(e.details!.start,e.details!.end);return {id:e.id,version:e.version,details:Object.fromEntries(Object.entries(e.details!).filter(([k])=>k!=='repeat'))};});
   case 'get_free_time':return this.calendar.freeTimeInTransaction(tx,user,date,a.min_duration_minutes??30);
   case 'get_current_scene':return this.calendar.currentSceneInTransaction(tx,user);
   case 'get_user_memories':return (await tx.user_memories.findMany({where:{user_id:user,id:{in:s.memory_ids},status:'active',deleted_at:null,OR:[{valid_until:null},{valid_until:{gt:new Date()}}],...(a.category?{category:a.category}:{})},orderBy:{id:'asc'},take:100})).map(r=>this.memory.view(r));
   case 'get_activity_templates':{const q={page:a.page??1,page_size:a.page_size??20},where={enabled:true,...(a.category_id?{category_id:a.category_id}:{})};return this.activity.page((await tx.activity_templates.findMany({where,orderBy:{id:'asc'},take:q.page_size,skip:(q.page-1)*q.page_size})).map(templateView),await tx.activity_templates.count({where}),q);}
   case 'get_activity_history':case 'get_feedback_history':{
    if(!s.start_date||!s.end_date)return denied();checkDate(s.start_date,s.end_date);
    if(name==='get_feedback_history'&&!(await tx.user_settings.findUnique({where:{user_id:user}}))?.feedback_use)return denied();
    const range={gte:midnight(s.start_date,tz),lt:dayBounds(s.end_date,tz).end},limit=a.limit??20;
    const where={user_id:user,created_at:range,...(name==='get_activity_history'?{status:{not:'running'}}:{deleted_at:null,allow_personalization:true})};
    const table=name==='get_activity_history'?tx.user_activities:tx.user_feedback;
    const cursor=a.cursor?await (table as any).findFirst({where:{...where,id:a.cursor}}):null;if(a.cursor&&!cursor)return denied();
    const rows:any[]=await (table as any).findMany({where:{...where,...(cursor?{OR:[{created_at:{lt:cursor.created_at}},{created_at:cursor.created_at,id:{lt:cursor.id}}]}:{})},orderBy:[{created_at:'desc'},{id:'desc'}],take:limit+1});
    const items=await Promise.all(rows.slice(0,limit).map(async r=>{if(name==='get_activity_history')return {id:r.id,recommendation_id:r.recommendation_id,status:r.status,elapsed_seconds:Math.floor(this.activity.milliseconds(r)/1000),version:r.version,...(r.started_at?{started_at:r.started_at.toISOString()}:{}),...(r.planned_event_id?{planned_event_id:r.planned_event_id}:{})};const {analysis,...v}=await this.feedback.view(tx,r);return v;}));
    return {items,has_more:rows.length>limit,...(rows.length>limit?{next_cursor:rows[limit-1].id}:{})};
   }
   case 'get_growth_overview':return this.activity.growthInTransaction(tx,user);
   default:return invalid();
  }
 }
}
