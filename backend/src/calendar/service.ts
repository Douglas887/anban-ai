import {Prisma,PrismaClient} from '@prisma/client';
import Redis from 'ioredis';
import {randomUUID} from 'node:crypto';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {CalendarAccess,Tx,canonical,conflict,missing,json} from './access';
import {TermInput,CourseInput,CourseException,EventInput,EventUpdate} from './schemas';
import {TermData,EventData,Occurrence,Period,expandCourses,expandEvents,gaps,overlaps,courseOccurs,wallParts,wallInstant} from './engine';
import {EventOperations,eventData} from './events';
import {TimetableImports,TimetableRecognizer,ConfirmInput} from './imports';
import {Interval} from '@nestjs/schedule';
import {addDays,calendarDays,dayBounds,localDay,midnight} from '../health/time';
const includeTerm={slots:{orderBy:{slot_no:'asc' as const}},courses:{where:{deleted_at:null},orderBy:[{created_at:'asc' as const},{id:'asc' as const}],include:{schedules:{where:{active_position:{not:null}},orderBy:{position:'asc' as const},include:{first_slot:true,last_slot:true,exceptions:true}}}}};
export class CalendarService{
 readonly access:CalendarAccess;
 readonly eventOps:EventOperations;
 readonly imports:TimetableImports;
 constructor(readonly db:PrismaClient,auth:AuthService,readonly redis:Redis,readonly clock=()=>new Date(),recognizer?:TimetableRecognizer){
  this.access=new CalendarAccess(db,auth);this.eventOps=new EventOperations(db,this.access,(tx,user,start,end)=>this.busy(tx,user,start,end),clock);
  this.imports=new TimetableImports(db,this.access,redis,{term:async(tx,user,id)=>this.termData(await this.rawTerm(tx,user,id)),busy:(tx,user,start,end)=>this.busy(tx,user,start,end),apply:(tx,user,task,input)=>this.applyImport(tx,user,task,input)},clock,recognizer);
 }
 async rawTerm(tx:Tx,user:string,id:string){
  const row=await tx.semesters.findFirst({where:{id,user_id:user},include:includeTerm});if(!row)return missing();return row;
 }
 private termData(row:Awaited<ReturnType<CalendarService['rawTerm']>>):TermData{
  return {id:row.id,version:row.version,details:{name:row.name,starts_on:row.starts_on.toISOString().slice(0,10),weeks:row.weeks,timezone:row.timezone,slots:row.slots.map(s=>({slot:s.slot_no,start:s.starts_at,end:s.ends_at}))},
   courses:row.courses.map(c=>({id:c.id,course:{name:c.name,...(c.teacher!==null?{teacher:c.teacher}:{}),times:c.schedules.map(s=>({weekday:s.weekday,first_slot:s.first_slot.slot_no,last_slot:s.last_slot.slot_no,weeks:s.weeks as number[],...(s.location!==null?{location:s.location}:{})}))}})),
   exceptions:row.courses.flatMap(c=>c.schedules.flatMap(s=>s.exceptions.map(e=>({course_id:c.id,schedule_index:s.position,kind:e.kind as CourseException['kind'],version:row.version,...(e.original_day?{original_day:e.original_day.toISOString().slice(0,10)}:{}),...(e.starts_at?{start:e.starts_at.toISOString()}:{}),...(e.ends_at?{end:e.ends_at.toISOString()}:{}),...(e.location!==null?{location:e.location}:{})}))))};
 }
 async allTerms(tx:Tx,user:string){
  const rows=await tx.semesters.findMany({where:{user_id:user},include:includeTerm,take:101});if(rows.length>100)throw new ApiError(422,14003,'学期数量超过当前展开上限');
  return rows.map(r=>this.termData(r));
 }
 async allEvents(tx:Tx,user:string){
  const rows=await tx.personal_events.findMany({where:{user_id:user,deleted_at:null},include:{exceptions:true},take:2001});if(rows.length>2000)throw new ApiError(422,14003,'日程数量超过当前展开上限');
  return rows.map(eventData);
 }
 async busy(tx:Tx,user:string,start:Date,end:Date){return [...expandCourses(await this.allTerms(tx,user),start,end),...expandEvents(await this.allEvents(tx,user),start,end)].sort((a,b)=>+a.start-+b.start);}
 private async timezone(tx:Tx,user:string){return (await tx.user_settings.findUnique({where:{user_id:user}}))?.timezone??'Asia/Shanghai';}
 private period(p:Period){return {start:p.start.toISOString(),end:p.end.toISOString()};}
 async table(tx:Tx,user:string,id:string,start?:string,end?:string){
  const term=this.termData(await this.rawTerm(tx,user,id));
  if(!!start!==!!end)throw new ApiError(400,90001,'课表起止日期须成对提交');
  const result={semester_id:id,version:term.version,courses:term.courses.map(c=>({...c,version:term.version})),exceptions:term.exceptions};
  if(!start||!end)return result;
  calendarDays(start,end);return {...result,occurrences:expandCourses([term],midnight(start,term.details.timezone),dayBounds(end,term.details.timezone).end).map(o=>({course_id:o.id,schedule_index:o.schedule_index,original_day:o.occurrence_date,...this.period(o),...(o.location!==undefined?{location:o.location}:{})}))};
 }
 semesters(token:string){return this.access.read(token,async(tx,id)=>(await this.allTerms(tx,id)).sort((a,b)=>b.details.starts_on.localeCompare(a.details.starts_on)).map(t=>({id:t.id,details:t.details,version:t.version})));}
 createSemester(token:string,input:TermInput,key:string){return this.access.write(token,'calendar.semester.create',key,input,async(tx,user)=>{
  if(await tx.semesters.count({where:{user_id:user}})>=100)throw new ApiError(422,14003,'学期数量超过上限');
  const id=randomUUID();await tx.semesters.create({data:{id,user_id:user,name:input.name,starts_on:new Date(input.starts_on+'T00:00:00Z'),weeks:input.weeks,timezone:input.timezone}});
  await tx.class_time_slots.createMany({data:input.slots.map(s=>({id:randomUUID(),semester_id:id,slot_no:s.slot,starts_at:s.start,ends_at:s.end}))});
  await this.access.log(tx,user,'semester',id,'create',null,1,undefined,input);return {id,details:input,version:1};
 });}
 timetable(token:string,input:{semester_id:string;start_date?:string;end_date?:string}){return this.access.read(token,(tx,id)=>this.table(tx,id,input.semester_id,input.start_date,input.end_date));}
 private checkVersion(actual:number,expected:number){if(actual!==expected||actual>=2147483647)return conflict();}
 private validateCourse(term:TermData,course:CourseInput){
  for(const time of course.times)if(time.weeks.some(w=>w>term.details.weeks)||!term.details.slots.some(s=>s.slot===time.first_slot)||!term.details.slots.some(s=>s.slot===time.last_slot))throw new ApiError(422,14003,'课程周数或节次不属于当前学期');
 }
 async saveCourse(tx:Tx,user:string,termId:string,input:CourseInput,id?:string){
  const raw=await this.rawTerm(tx,user,termId),term=this.termData(raw);this.validateCourse(term,input);
  const existing=id?raw.courses.find(c=>c.id===id):undefined;if(id&&!existing)return missing();
  const courseId=id??randomUUID();
  if(existing)await tx.courses.update({where:{id:courseId},data:{name:input.name,teacher:input.teacher??null}});
  else{if(raw.courses.length>=300)throw new ApiError(422,14003,'课程数量超过上限');await tx.courses.create({data:{id:courseId,semester_id:termId,name:input.name,teacher:input.teacher}});}
  for(const [position,time] of input.times.entries()){
   const old=existing?.schedules.find(s=>s.position===position),oldView=term.courses.find(c=>c.id===courseId)?.course.times[position];
   if(old&&canonical(time)===canonical(oldView))continue;
   if(old)await tx.course_schedules.update({where:{id:old.id},data:{active_position:null,archived_at:this.clock()}});
   await tx.course_schedules.create({data:{id:randomUUID(),course_id:courseId,position,active_position:position,weekday:time.weekday,weeks:time.weeks,first_slot_id:raw.slots.find(s=>s.slot_no===time.first_slot)!.id,last_slot_id:raw.slots.find(s=>s.slot_no===time.last_slot)!.id,location:time.location}});
  }
  await tx.course_schedules.updateMany({where:{course_id:courseId,active_position:{gte:input.times.length}},data:{active_position:null,archived_at:this.clock()}});
  return courseId;
 }
 private async assertCourse(tx:Tx,user:string,termId:string,courseId:string){
  const term=this.termData(await this.rawTerm(tx,user,termId)),start=midnight(term.details.starts_on,term.details.timezone),end=midnight(addDays(term.details.starts_on,term.details.weeks*7),term.details.timezone);
  const all=await this.busy(tx,user,start,end),target=all.filter(o=>o.kind==='course'&&o.id===courseId),others=all.filter(o=>o.kind!=='course'||o.id!==courseId);
  if(target.some((o,i)=>target.slice(i+1).some(p=>overlaps(o,p))||others.some(p=>overlaps(o,p))))throw new ApiError(409,14002,'课程时间与现有安排重叠');
 }
 private async bumpTerm(tx:Tx,id:string){return tx.semesters.update({where:{id},data:{version:{increment:1}}});}
 createCourse(token:string,input:{semester_id:string;course:CourseInput;version:number},key:string){return this.access.write(token,'calendar.course.create',key,input,async(tx,user)=>{
  const raw=await this.rawTerm(tx,user,input.semester_id);this.checkVersion(raw.version,input.version);
  const id=await this.saveCourse(tx,user,raw.id,input.course);await this.assertCourse(tx,user,raw.id,id);const next=await this.bumpTerm(tx,raw.id);
  await this.access.log(tx,user,'semester',raw.id,'course.create',raw.version,next.version,undefined,{id,course:input.course});
  return {id,course:input.course,version:next.version};
 });}
 updateCourse(token:string,id:string,input:{course:CourseInput;version:number},key:string){return this.access.write(token,'calendar.course.update',key,{id,...input},async(tx,user)=>{
  const course=await tx.courses.findFirst({where:{id,deleted_at:null,semester:{user_id:user}}});if(!course)return missing();
  const raw=await this.rawTerm(tx,user,course.semester_id);this.checkVersion(raw.version,input.version);const before=this.termData(raw).courses.find(c=>c.id===id);
  await this.saveCourse(tx,user,raw.id,input.course,id);await this.assertCourse(tx,user,raw.id,id);const next=await this.bumpTerm(tx,raw.id);
  await this.access.log(tx,user,'semester',raw.id,'course.update',raw.version,next.version,before,{id,course:input.course});return {id,course:input.course,version:next.version};
 });}
 deleteCourse(token:string,id:string,version:number,key:string){return this.access.write(token,'calendar.course.delete',key,{id,version},async(tx,user)=>{
  const course=await tx.courses.findFirst({where:{id,deleted_at:null,semester:{user_id:user}}});if(!course)return missing();
  const raw=await this.rawTerm(tx,user,course.semester_id);this.checkVersion(raw.version,version);await tx.courses.update({where:{id},data:{deleted_at:this.clock()}});const next=await this.bumpTerm(tx,raw.id);
  await this.access.log(tx,user,'semester',raw.id,'course.delete',raw.version,next.version,this.termData(raw).courses.find(c=>c.id===id));return {changed:true};
 });}
 exception(token:string,input:CourseException,key:string){return this.access.write(token,'calendar.course.exception',key,input,async(tx,user)=>{
  const course=await tx.courses.findFirst({where:{id:input.course_id,deleted_at:null,semester:{user_id:user}}});if(!course)return missing();
  const raw=await this.rawTerm(tx,user,course.semester_id),term=this.termData(raw);this.checkVersion(raw.version,input.version);
  const item=term.courses.find(c=>c.id===course.id)!;
  const matches=item.course.times.map((time,index)=>({time,index})).filter(x=>input.kind==='add'||courseOccurs(term.details,x.time,input.original_day!));
  const match=input.schedule_index!==undefined?matches.find(m=>m.index===input.schedule_index):matches.length===1?matches[0]:undefined;
  if(!match)throw new ApiError(400,90001,'原课次不存在或存在多个课次，请明确schedule_index');
  if(input.start&&(localDay(new Date(input.start),term.details.timezone)<term.details.starts_on||localDay(new Date(input.end!),term.details.timezone)>=addDays(term.details.starts_on,term.details.weeks*7)))throw new ApiError(422,14003,'新增或移动课次须位于学期范围内');
  const schedule=raw.courses.find(c=>c.id===course.id)!.schedules.find(s=>s.position===match.index)!;
  const occurrence_key=input.kind==='add'?'add:'+new Date(input.start!).toISOString():'base:'+input.original_day;
  const data={kind:input.kind,original_day:input.original_day?new Date(input.original_day+'T00:00:00Z'):null,starts_at:input.start?new Date(input.start):null,ends_at:input.end?new Date(input.end):null,location:input.location??null};
  await tx.schedule_exceptions.upsert({where:{schedule_id_occurrence_key:{schedule_id:schedule.id,occurrence_key}},create:{id:randomUUID(),schedule_id:schedule.id,occurrence_key,...data},update:data});
  await this.assertCourse(tx,user,raw.id,course.id);const next=await this.bumpTerm(tx,raw.id);await this.access.log(tx,user,'semester',raw.id,'course.exception',raw.version,next.version,undefined,input);return this.table(tx,user,raw.id);
 });}
 freeTime(token:string,date:string,min:number){return this.access.read(token,(tx,user)=>this.freeTimeInTransaction(tx,user,date,min));}
 async freeTimeInTransaction(tx:Tx,user:string,date:string,min:number){
  const tz=await this.timezone(tx,user),{start,end}=dayBounds(date,tz);return gaps(start,end,await this.busy(tx,user,start,end),min).map(p=>this.period(p));
 }
 events(token:string,input:{start_date:string;end_date:string}){return this.access.read(token,(tx,user)=>this.eventsInTransaction(tx,user,input));}
 async eventsInTransaction(tx:Tx,user:string,input:{start_date:string;end_date:string}){
  calendarDays(input.start_date,input.end_date);const tz=await this.timezone(tx,user);
  return expandEvents(await this.allEvents(tx,user),midnight(input.start_date,tz),dayBounds(input.end_date,tz).end).map(o=>({id:o.id,details:o.details,version:o.version,occurrence_date:o.occurrence_date}));
 }
 createEventInTransaction(tx:Tx,user:string,input:{event:EventInput;allow_conflict:boolean}){return this.eventOps.createInTransaction(tx,user,input);}
 createEvent(token:string,input:{event:EventInput;allow_conflict:boolean},key:string){return this.eventOps.create(token,input,key);}
 updateEvent(token:string,id:string,input:EventUpdate,key:string){return this.eventOps.update(token,id,input,key);}
 deleteEvent(token:string,id:string,input:{scope:'single'|'future'|'all';occurrence_date:string;version:number},key:string){return this.eventOps.delete(token,id,input,key);}
 checkConflicts(token:string,input:{start:string;end:string;exclude_event_id?:string}){return this.access.read(token,async(tx,user)=>{
  const start=new Date(input.start),end=new Date(input.end);if(+end<=+start||+end-+start>7*86400000)throw new ApiError(400,90001,'冲突检测时间范围无效');
  if(input.exclude_event_id&&!await tx.personal_events.findFirst({where:{id:input.exclude_event_id,user_id:user,deleted_at:null}}))return missing();
  const busy=(await this.busy(tx,user,start,end)).filter(o=>o.kind!=='event'||o.id!==input.exclude_event_id);
  const tz=await this.timezone(tx,user),bounds=dayBounds(localDay(start,tz),tz),dayBusy=(await this.busy(tx,user,bounds.start,bounds.end)).filter(o=>o.kind!=='event'||o.id!==input.exclude_event_id);
  const minutes=(+end-+start)/60000;
  return {conflicts:busy.filter(p=>overlaps(p,{start,end})).map(p=>this.period(p)),alternatives:gaps(bounds.start,bounds.end,dayBusy,minutes).slice(0,10).map(p=>this.period({start:p.start,end:new Date(+p.start+minutes*60000)}))};
 });}
 suggestions(token:string,input:{date:string;duration_minutes:number;preferences?:string[]}){return this.access.read(token,async(tx,user)=>{
  const tz=await this.timezone(tx,user),bounds=dayBounds(input.date,tz),now=this.clock(),start=input.date===localDay(now,tz)?new Date(Math.max(+now,+bounds.start)):bounds.start;
  if(+bounds.end<=+now)return [];
  const available=gaps(start,bounds.end,await this.busy(tx,user,start,bounds.end),input.duration_minutes),bands:Record<string,[string,string]>={morning:['06:00','12:00'],afternoon:['12:00','18:00'],evening:['18:00','24:00']};
  const preferences=[...new Set(input.preferences??[])].filter(p=>bands[p]),selected=[...preferences,'any'],results:Period[]=[];
  for(const preference of selected){
   const band=preference==='any'?{start:bounds.start,end:bounds.end}:{start:wallInstant(input.date,bands[preference][0],tz),end:bands[preference][1]==='24:00'?bounds.end:wallInstant(input.date,bands[preference][1],tz)};
   for(const gap of available){const at=Math.max(+gap.start,+band.start),end=at+input.duration_minutes*60000;if(Math.min(+gap.end,+band.end)>=end&&!results.some(p=>+p.start===at&&+p.end===end))results.push({start:new Date(at),end:new Date(end)});if(results.length>=20)break;}
   if(results.length>=20)break;
  }
  return results.map(p=>this.period(p));
 });}
 currentScene(token:string){return this.access.read(token,(tx,user)=>this.currentSceneInTransaction(tx,user));}
 async currentSceneInTransaction(tx:Tx,user:string){
  const now=this.clock(),tz=await this.timezone(tx,user),day=localDay(now,tz),bounds=dayBounds(day,tz),busy=await this.busy(tx,user,bounds.start,bounds.end),current=busy.filter(p=>+p.start<=+now&&+p.end>+now),classes=busy.filter(p=>p.kind==='course');
  const settings=await tx.user_settings.findUnique({where:{user_id:user}}),clock=wallParts(now,tz).clock.slice(0,5),quiet=!!settings?.quiet_start&&!!settings.quiet_end&&(settings.quiet_start<=settings.quiet_end?clock>=settings.quiet_start&&clock<settings.quiet_end:clock>=settings.quiet_start||clock<settings.quiet_end);
  let muted=!settings?.care_enabled||quiet||!!settings.paused_until&&+settings.paused_until>+now||current.some(p=>p.mute_care);
  const inClass=current.filter(p=>p.kind==='course');if(inClass.length)return {scene:'in_class',until:new Date(Math.max(...inClass.map(p=>+p.end))).toISOString(),muted:true};
  if(current.length)return {scene:'personal_event',until:new Date(Math.min(...current.map(p=>+p.end))).toISOString(),muted};
  const active=(await this.allTerms(tx,user)).some(t=>{const date=localDay(now,t.details.timezone);return t.courses.length>0&&date>=t.details.starts_on&&date<addDays(t.details.starts_on,t.details.weeks*7);});
  if(!active)return {scene:'unknown',muted};
  const next=classes.find(p=>+p.start>+now),before=classes.some(p=>+p.end<=+now);
  return {scene:before&&next?'class_break':before&&!next?'classes_finished':'free_time',until:(next?.start??bounds.end).toISOString(),muted};
 }
 recognize(token:string,input:{semester_id:string;file_ids:string[]},key:string){return this.imports.recognize(token,input,key);}
 importStatus(token:string,id:string){return this.imports.status(token,id);}
 confirmImport(token:string,input:ConfirmInput,key:string){return this.imports.confirm(token,input,key);}
 private async applyImport(tx:Tx,user:string,task:Prisma.timetable_import_tasksGetPayload<{}>,input:ConfirmInput){
  const term=this.termData(await this.rawTerm(tx,user,task.semester_id));this.checkVersion(term.version,input.version);if(input.version!==task.base_version)return conflict();
  const ids=input.courses.map(c=>c.id),removals=[...new Set(input.remove_ids)],absent=(task.diff as any)?.absent as string[]??[];
  if(new Set(ids).size!==ids.length||input.mode==='merge'&&removals.length||removals.some(id=>!absent.includes(id)||ids.includes(id)))throw new ApiError(400,90001,'课程列表或明确删除范围无效');
  for(const id of removals){if(!term.courses.some(c=>c.id===id))return missing();await tx.courses.update({where:{id},data:{deleted_at:this.clock()}});}
  const changed:string[]=[];
  for(const item of input.courses){
   const old=term.courses.find(c=>c.id===item.id),isNew=/^new:[0-9a-f-]{36}$/i.test(item.id);if(!old&&!isNew)return missing();
   const id=await this.saveCourse(tx,user,term.id,item.course,old?.id);
   if(!old||canonical(old.course.times)!==canonical(item.course.times))changed.push(id);
  }
  for(const id of changed)await this.assertCourse(tx,user,term.id,id);
  const next=await this.bumpTerm(tx,term.id);await this.access.log(tx,user,'semester',term.id,'import.confirm',term.version,next.version,term.courses,{import_id:task.id,mode:input.mode,removed:removals});return this.table(tx,user,term.id);
 }
 @Interval(15000) recoverImports(){return this.imports.recover();}
 onModuleDestroy(){return this.imports.close();}
}
