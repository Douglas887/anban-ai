import {ApiError} from '../auth/store';
import {addDays,calendarDays,localDay} from '../health/time';
import {TermInput,CourseItem,CourseException,EventInput} from './schemas';
export type Period={start:Date;end:Date};
export type Occurrence=Period&{id:string;kind:'course'|'event';occurrence_date:string;title:string;timezone:string;mute_care:boolean;version:number;schedule_index?:number;location?:string;details?:EventInput};
export type TermData={id:string;version:number;details:TermInput;courses:CourseItem[];exceptions:CourseException[]};
export type EventException={occurrence_date:string;kind:'modify'|'cancel';overrides?:EventInput};
export type EventData={id:string;version:number;details:EventInput;active_from?:string;active_until?:string;exceptions:EventException[]};
const fail=(message:string):never=>{throw new ApiError(422,14003,message);};
const formatters=new Map<string,Intl.DateTimeFormat>();
export function wallParts(at:Date,tz:string){
 let f=formatters.get(tz);if(!f){f=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});if(formatters.size>=64)formatters.delete(formatters.keys().next().value!);formatters.set(tz,f);}
 const p=Object.fromEntries(f.formatToParts(at).map(x=>[x.type,x.value]));
 return {day:p.year.padStart(4,'0')+'-'+p.month+'-'+p.day,clock:p.hour+':'+p.minute+':'+p.second+'.'+String(at.getUTCMilliseconds()).padStart(3,'0')};
}
export function wallInstant(day:string,clock:string,tz:string,after?:Date){
 const normalized=clock.length===5?clock+':00.000':clock,target=Date.parse(day+'T'+normalized+'Z'),offsets=new Set<number>();
 for(const h of [-36,-12,0,12,36]){
  const at=new Date(target+h*3600000),p=wallParts(at,tz);offsets.add(Date.parse(p.day+'T'+p.clock+'Z')-+at);
 }
 const candidates=[...offsets].map(offset=>new Date(target-offset)).filter(at=>{const p=wallParts(at,tz);return p.day===day&&p.clock===normalized&&(!after||+at>+after);}).sort((a,b)=>+a-+b);
 if(!candidates.length)return fail('该时区的日程时刻不存在或无法形成有效区间');return candidates[0];
}
export function overlaps(a:Period,b:Period){return +a.start<+b.end&&+a.end>+b.start;}
export function conflictingCourseIds(proposed:(Period&{id:string})[],busy:Period[]){
 const rows:(Period&{proposal?:string})[]=[...proposed.map(p=>({...p,proposal:p.id})),...busy];
 rows.sort((a,b)=>+a.start-+b.start||+b.end-+a.end);
 const ids=new Set<string>();let furthest:typeof rows[number]|undefined;
 for(const row of rows){
  if(furthest&&+row.start<+furthest.end){if(row.proposal)ids.add(row.proposal);if(furthest.proposal)ids.add(furthest.proposal);}
  if(!furthest||+row.end>+furthest.end)furthest=row;
 }
 return ids;
}
export const weekday=(day:string)=>(new Date(day+'T00:00:00Z').getUTCDay()+6)%7+1;
export function courseDay(term:TermInput,time:CourseItem['course']['times'][number],week:number){return addDays(term.starts_on,(week-1)*7+(time.weekday-weekday(term.starts_on)+7)%7);}
export function courseOccurs(term:TermInput,time:CourseItem['course']['times'][number],day:string){return time.weeks.some(w=>w<=term.weeks&&courseDay(term,time,w)===day);}
function bounded<T>(list:T[]){if(list.length>20000)fail('日程展开数量过多，请缩小范围');}
export function expandCourses(terms:TermData[],start:Date,end:Date){
 const result:Occurrence[]=[];
 for(const term of terms){
  const tz=term.details.timezone,from=localDay(start,tz),to=localDay(new Date(+end-1),tz);
  for(const item of term.courses)for(const [index,time] of item.course.times.entries()){
   const exceptions=term.exceptions.filter(e=>e.course_id===item.id&&(e.schedule_index??0)===index);
   for(const week of time.weeks){
    if(week>term.details.weeks)fail('课程周数超出学期');
    const day=courseDay(term.details,time,week),exception=exceptions.find(e=>e.kind!=='add'&&e.original_day===day);
    if(exception?.kind==='cancel')continue;
    if(!exception&&(day<from||day>to))continue;
    const first=term.details.slots.find(s=>s.slot===time.first_slot),last=term.details.slots.find(s=>s.slot===time.last_slot);
    if(!first||!last)fail('课程引用了不存在的节次');
    const a=exception?.start?new Date(exception.start):wallInstant(day,first!.start,tz),b=exception?.end?new Date(exception.end):wallInstant(day,last!.end,tz,a);
    const row:Occurrence={id:item.id,kind:'course',occurrence_date:day,title:item.course.name,timezone:tz,mute_care:true,version:term.version,schedule_index:index,start:a,end:b,location:exception?.location??time.location};
    if(overlaps(row,{start,end})){result.push(row);bounded(result);}
   }
   for(const exception of exceptions.filter(e=>e.kind==='add')){
    if(!exception.start||!exception.end)fail('新增课次缺少起止时间');
    const row:Occurrence={id:item.id,kind:'course',occurrence_date:exception.original_day??localDay(new Date(exception.start!),tz),title:item.course.name,timezone:tz,mute_care:true,version:term.version,schedule_index:index,start:new Date(exception.start!),end:new Date(exception.end!),location:exception.location??time.location};
    if(overlaps(row,{start,end})){result.push(row);bounded(result);}
   }
  }
 }
 return result.sort((a,b)=>+a.start-+b.start||a.id.localeCompare(b.id));
}
export function eventOccurs(event:EventData,day:string){
 const details=event.details,first=localDay(new Date(details.start),details.timezone),repeat=details.repeat;
 if(day<first||event.active_from&&day<event.active_from||event.active_until&&day>event.active_until||repeat?.until&&day>repeat.until)return false;
 if(!repeat)return day===first;
 return repeat.frequency==='daily'||(repeat.weekdays??[weekday(first)]).includes(weekday(day));
}
export function eventAt(event:EventData,day:string):Occurrence|undefined{
 if(!eventOccurs(event,day))return undefined;
 const e=event.details,exception=event.exceptions.find(x=>x.occurrence_date===day);
 if(exception?.kind==='cancel')return undefined;
 const originalStart=new Date(e.start),originalEnd=new Date(e.end),a=wallParts(originalStart,e.timezone),b=wallParts(originalEnd,e.timezone);
 const delta=Math.round((Date.parse(b.day)-Date.parse(a.day))/86400000);
 const start=exception?.overrides?new Date(exception.overrides.start):day===a.day?originalStart:wallInstant(day,a.clock,e.timezone);
 const end=exception?.overrides?new Date(exception.overrides.end):day===a.day?originalEnd:wallInstant(addDays(day,delta),b.clock,e.timezone,start);
 const details={...e,...exception?.overrides,start:start.toISOString(),end:end.toISOString()};
 return {id:event.id,kind:'event',occurrence_date:day,title:details.title,timezone:details.timezone,mute_care:details.mute_care,version:event.version,start,end,location:details.location,details};
}
export function expandEvents(events:EventData[],start:Date,end:Date){
 const rows:Occurrence[]=[];
 for(const event of events){
  const tz=event.details.timezone,first=localDay(new Date(event.details.start),tz),last=localDay(new Date(event.details.end),tz),span=Math.round((Date.parse(last)-Date.parse(first))/86400000);
  // Internal conflict windows include the tail of the final (up to seven-day) instance.
  const days=new Set(calendarDays(addDays(localDay(start,tz),-span),localDay(new Date(+end-1),tz),400));
  for(const x of event.exceptions)if(x.kind==='modify'&&x.overrides&&overlaps({start:new Date(x.overrides.start),end:new Date(x.overrides.end)},{start,end}))days.add(x.occurrence_date);
  for(const day of [...days].sort()){
   const row=eventAt(event,day);if(row&&overlaps(row,{start,end})){rows.push(row);bounded(rows);}
  }
 }
 return rows.sort((a,b)=>+a.start-+b.start||a.id.localeCompare(b.id));
}
export function gaps(start:Date,end:Date,busy:Period[],minMinutes:number){
 const windows=busy.filter(p=>overlaps(p,{start,end})).map(p=>({start:new Date(Math.max(+start,+p.start)),end:new Date(Math.min(+end,+p.end))})).sort((a,b)=>+a.start-+b.start);
 const result:Period[]=[];let through=+start;
 for(const p of windows){if(+p.start-through>=minMinutes*60000)result.push({start:new Date(through),end:p.start});through=Math.max(through,+p.end);}
 if(+end-through>=minMinutes*60000)result.push({start:new Date(through),end});
 return result;
}
