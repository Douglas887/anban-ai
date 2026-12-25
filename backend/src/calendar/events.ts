import {Prisma,PrismaClient} from '@prisma/client';
import {randomUUID} from 'node:crypto';
import {ApiError} from '../auth/store';
import {CalendarAccess,Tx,json,conflict,missing} from './access';
import {EventInput,EventUpdate} from './schemas';
import {EventData,eventAt,eventOccurs,expandEvents,Occurrence,overlaps,weekday} from './engine';
import {addDays,localDay,midnight,dayBounds} from '../health/time';
export type EventRow=Prisma.personal_eventsGetPayload<{include:{exceptions:true}}>;
export function eventData(r:EventRow):EventData{
 return {id:r.id,version:r.version,details:{title:r.title,start:r.starts_at.toISOString(),end:r.ends_at.toISOString(),timezone:r.timezone,mute_care:r.mute_care,...(r.recurrence?{repeat:r.recurrence as EventInput['repeat']}:{}),...(r.reminder_min!==null?{reminder_minutes:r.reminder_min}:{}),...(r.location!==null?{location:r.location}:{})},...(r.active_from?{active_from:r.active_from.toISOString().slice(0,10)}:{}),...(r.active_until?{active_until:r.active_until.toISOString().slice(0,10)}:{}),exceptions:r.exceptions.map(e=>({occurrence_date:e.occurrence_date.toISOString().slice(0,10),kind:e.kind as 'modify'|'cancel',...(e.overrides?{overrides:e.overrides as EventInput}:{})}))};
}
function normalize(e:EventInput):EventInput{
 return {...e,start:new Date(e.start).toISOString(),end:new Date(e.end).toISOString(),...(e.repeat?{repeat:{...e.repeat,...(e.repeat.frequency==='weekly'?{weekdays:e.repeat.weekdays??[weekday(localDay(new Date(e.start),e.timezone))]}:{})}}:{})};
}
function rowValues(e:EventInput){return {title:e.title,starts_at:new Date(e.start),ends_at:new Date(e.end),timezone:e.timezone,recurrence:e.repeat?json(e.repeat):Prisma.DbNull,reminder_min:e.reminder_minutes??null,mute_care:e.mute_care,location:e.location??null};}
export class EventOperations{
 constructor(private db:PrismaClient,private access:CalendarAccess,private busy:(tx:Tx,user:string,start:Date,end:Date)=>Promise<Occurrence[]>,private clock:()=>Date){}
 private async own(tx:Tx,user:string,id:string){const row=await tx.personal_events.findFirst({where:{id,user_id:user,deleted_at:null},include:{exceptions:true}});if(!row)return missing();return row;}
 private version(actual:number,expected:number){if(actual!==expected||actual>=2147483647)return conflict();}
 private until(data:EventData){
  const e=data.details,first=localDay(new Date(e.start),e.timezone),limit=addDays(first,365);
  return e.repeat?(e.repeat.until&&e.repeat.until<limit?e.repeat.until:limit):localDay(new Date(e.end),e.timezone);
 }
 private async validate(tx:Tx,user:string,data:EventData,allow:boolean,single?:string){
  const until=single?localDay(new Date(eventAt(data,single)!.details!.end),eventAt(data,single)!.timezone):this.until(data);
  const point=single?eventAt(data,single):undefined,start=point?.start??midnight(localDay(new Date(data.details.start),data.details.timezone),data.details.timezone),end=point?.end??dayBounds(until,data.details.timezone).end;
  const targets=single?(point?[point]:[]):expandEvents([data],start,end);
  if(allow)return until;
  const checkedStart=new Date(Math.min(+start,...targets.map(o=>+o.start))),checkedEnd=new Date(Math.max(+end,...targets.map(o=>+o.end)));
  const existing=(await this.busy(tx,user,checkedStart,checkedEnd)).filter(o=>o.kind!=='event'||o.id!==data.id||single&&o.occurrence_date!==single);
  if(targets.some((o,i)=>targets.slice(i+1).some(p=>overlaps(o,p))||existing.some(p=>overlaps(o,p))))throw new ApiError(409,14002,'日程与现有安排重叠，请明确确认');
  return until;
 }
 private view(data:EventData,until:string,single?:string){
  return {id:data.id,details:single?eventAt(data,single)!.details!:data.details,version:data.version,...(single?{occurrence_date:single}:{}),checked_until:until};
 }
 create(token:string,input:{event:EventInput;allow_conflict:boolean},key:string){
  const event=normalize(input.event);
  return this.access.write(token,'calendar.event.create',key,{event,allow_conflict:input.allow_conflict},(tx,user)=>this.createInTransaction(tx,user,{...input,event}));
 }
 async createInTransaction(tx:Tx,user:string,input:{event:EventInput;allow_conflict:boolean}){
   const event=normalize(input.event);
   if(await tx.personal_events.count({where:{user_id:user,deleted_at:null}})>=2000)throw new ApiError(422,14003,'日程数量超过上限');
   const row=await tx.personal_events.create({data:{id:randomUUID(),user_id:user,...rowValues(event)},include:{exceptions:true}}),data=eventData(row);
   const until=await this.validate(tx,user,data,input.allow_conflict);
   await this.access.log(tx,user,'event',row.id,'create',null,1,undefined,event);return this.view(data,until);
 }

 update(token:string,id:string,input:EventUpdate,key:string){
  const event=normalize(input.event);
  return this.access.write(token,'calendar.event.update',key,{id,...input,event},async(tx,user)=>{
   return this.updateInTransaction(tx,user,id,{...input,event});
  });
 }
 async updateInTransaction(tx:Tx,user:string,id:string,input:EventUpdate){const event=normalize(input.event);
   const row=await this.own(tx,user,id),before=eventData(row);this.version(row.version,input.version);
   if(!eventOccurs(before,input.occurrence_date))throw new ApiError(400,90001,'目标日期不是此系列实例');
   if(input.scope==='single'){
    const overrides={...event};delete overrides.repeat;
    await tx.personal_event_exceptions.upsert({where:{event_id_occurrence_date:{event_id:id,occurrence_date:new Date(input.occurrence_date+'T00:00:00Z')}},create:{id:randomUUID(),event_id:id,occurrence_date:new Date(input.occurrence_date+'T00:00:00Z'),kind:'modify',overrides:json(overrides)},update:{kind:'modify',overrides:json(overrides)}});
    await tx.personal_events.update({where:{id},data:{version:{increment:1},reminder_generation:{increment:1}}});
    const data=eventData(await this.own(tx,user,id)),until=await this.validate(tx,user,data,input.allow_conflict,input.occurrence_date);
    await this.access.log(tx,user,'event',id,'single.update',row.version,data.version,undefined,{occurrence_date:input.occurrence_date});return this.view(data,until,input.occurrence_date);
   }
   if(input.scope==='all'){
    const next:EventData={...before,details:event,version:row.version+1};
    for(const x of next.exceptions)if(!eventOccurs(next,x.occurrence_date))throw new ApiError(409,14001,'新重复规则不能承载既有例外');
    await tx.personal_events.update({where:{id},data:{...rowValues(event),version:{increment:1},reminder_generation:{increment:1}}});
    const until=await this.validate(tx,user,next,input.allow_conflict);await this.access.log(tx,user,'event',id,'all.update',row.version,next.version,before.details,event);return this.view(next,until);
   }
   const now=this.clock(),target=eventAt(before,input.occurrence_date);
   if(!target||+target.start<+now||input.occurrence_date<localDay(now,before.details.timezone)||Date.parse(event.start)<+now)throw new ApiError(400,90001,'未来拆分不能改写已开始的实例');
   const first=localDay(new Date(event.start),event.timezone),shift=Math.round((Date.parse(first)-Date.parse(input.occurrence_date))/86400000),newId=randomUUID();
   const exceptions=before.exceptions.filter(x=>x.occurrence_date>=input.occurrence_date);
   const next:EventData={id:newId,version:1,details:event,exceptions:[],active_from:first};
   for(const x of exceptions){
    if(x.overrides&&Date.parse(x.overrides.start)<+now)throw new ApiError(409,14001,'未来范围含已发生的例外，不能自动拆分');
    const date=addDays(x.occurrence_date,shift);if(!eventOccurs(next,date))throw new ApiError(409,14001,'新重复规则不能承载未来例外');
    next.exceptions.push({...x,occurrence_date:date});
   }
   await tx.personal_events.update({where:{id},data:{active_until:new Date(addDays(input.occurrence_date,-1)+'T00:00:00Z'),version:{increment:1},reminder_generation:{increment:1}}});
   await tx.personal_events.create({data:{id:newId,user_id:user,...rowValues(event),active_from:new Date(first+'T00:00:00Z'),parent_event_id:id}});
   for(const x of exceptions){const date=addDays(x.occurrence_date,shift);await tx.personal_event_exceptions.update({where:{event_id_occurrence_date:{event_id:id,occurrence_date:new Date(x.occurrence_date+'T00:00:00Z')}},data:{event_id:newId,occurrence_date:new Date(date+'T00:00:00Z')}});}
   const until=await this.validate(tx,user,next,input.allow_conflict);
   await this.access.log(tx,user,'event',id,'future.split',row.version,row.version+1,undefined,{new_id:newId,from:input.occurrence_date});return this.view(next,until);
 }

 delete(token:string,id:string,input:{scope:'single'|'future'|'all';occurrence_date:string;version:number},key:string){
  return this.access.write(token,'calendar.event.delete',key,{id,...input},async(tx,user)=>{
   return this.deleteInTransaction(tx,user,id,input);
  });
 }
 async deleteInTransaction(tx:Tx,user:string,id:string,input:{scope:'single'|'future'|'all';occurrence_date:string;version:number}){
   const row=await this.own(tx,user,id),data=eventData(row);this.version(row.version,input.version);
   if(!eventOccurs(data,input.occurrence_date))throw new ApiError(400,90001,'目标日期不是此系列实例');
   const now=this.clock(),selected=eventAt(data,input.occurrence_date);
   if(input.scope==='single'){
    if(selected&&+selected.start<+now)throw new ApiError(409,14001,'已开始的日程保留为历史');
    await tx.personal_event_exceptions.upsert({where:{event_id_occurrence_date:{event_id:id,occurrence_date:new Date(input.occurrence_date+'T00:00:00Z')}},create:{id:randomUUID(),event_id:id,occurrence_date:new Date(input.occurrence_date+'T00:00:00Z'),kind:'cancel'},update:{kind:'cancel',overrides:Prisma.DbNull}});
   }else{
    const today=localDay(now,data.details.timezone),current=eventAt(data,today);
    let cutoff=input.scope==='future'?input.occurrence_date:current&&+current.start<+now?addDays(today,1):today;
    if(input.scope==='future'&&(!selected||+selected.start<+now||cutoff<today))throw new ApiError(409,14001,'未来范围不能删除已发生历史');
    const truncates=!row.active_until||cutoff<=row.active_until.toISOString().slice(0,10);
    const pending=input.scope==='all'?data.exceptions.filter(x=>x.kind==='modify'&&eventOccurs(data,x.occurrence_date)&&x.occurrence_date<cutoff&&x.overrides&&Date.parse(x.overrides.start)>=+now):[];
    if(!truncates&&!pending.length)return {changed:false};
    for(const x of data.exceptions.filter(x=>eventOccurs(data,x.occurrence_date)&&x.occurrence_date>=cutoff&&x.overrides&&Date.parse(x.overrides.start)<+now)){
     const e={...x.overrides!};delete e.repeat;
     await tx.personal_events.create({data:{id:randomUUID(),user_id:user,...rowValues(e),reminder_min:null,parent_event_id:id}});
    }
    if(truncates)await tx.personal_events.update({where:{id},data:{active_until:new Date(addDays(cutoff,-1)+'T00:00:00Z'),...(localDay(row.starts_at,row.timezone)>=cutoff?{deleted_at:now}:{})}});
    for(const x of pending)await tx.personal_event_exceptions.update({where:{event_id_occurrence_date:{event_id:id,occurrence_date:new Date(x.occurrence_date+'T00:00:00Z')}},data:{kind:'cancel',overrides:Prisma.DbNull}});
   }
   await tx.personal_events.update({where:{id},data:{version:{increment:1},reminder_generation:{increment:1}}});
   await this.access.log(tx,user,'event',id,input.scope+'.delete',row.version,row.version+1,undefined,{occurrence_date:input.occurrence_date});return {changed:true};
 }
}
