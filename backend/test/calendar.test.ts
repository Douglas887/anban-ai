import {describe,it,expect} from 'vitest';
import {expandCourses,expandEvents,gaps,wallInstant,overlaps,conflictingCourseIds} from '../src/calendar/engine';
import {termSchema,eventInputSchema} from '../src/calendar/schemas';
const term={id:'term',version:1,details:{name:'春季',starts_on:'2027-01-04',weeks:4,timezone:'Asia/Shanghai',slots:[{slot:1,start:'08:00',end:'08:45'},{slot:2,start:'08:55',end:'09:40'}]},courses:[{id:'course',course:{name:'摄影',times:[{weekday:1,first_slot:1,last_slot:2,weeks:[1,3]}]}}],exceptions:[] as any[]};
const at=(s:string)=>new Date(s);
describe('calendar expansion and interval algebra',()=>{
 it('finds overlapping proposal IDs while preserving adjacency and nested conflicts',()=>{
  const p=(id:string,start:number,end:number)=>({id,start:new Date(start),end:new Date(end)});
  expect([...conflictingCourseIds([p('long',1,10),p('inner',2,3),p('late',8,12),p('adjacent',12,15),p('external',20,22)],[p('busy',21,25)])].sort()).toEqual(['external','inner','late','long']);
 });
 it('handles a full timetable and large busy list in a bounded interval scan',()=>{
  const proposed=Array.from({length:8736},(_,i)=>({id:'c'+i,start:new Date(i*4),end:new Date(i*4+1)})),busy=Array.from({length:19000},(_,i)=>({start:new Date(i*4+1),end:new Date(i*4+2)}));
  expect(conflictingCourseIds(proposed,busy).size).toBe(0);
 });
 it('expands declared teaching weeks in the semester timezone',()=>{
  const list=expandCourses([term],at('2027-01-01Z'),at('2027-02-01Z'));
  expect(list.map(x=>[x.start.toISOString(),x.end.toISOString()])).toEqual([['2027-01-04T00:00:00.000Z','2027-01-04T01:40:00.000Z'],['2027-01-18T00:00:00.000Z','2027-01-18T01:40:00.000Z']]);
 });
 it('applies cancellation, movement and extra lessons without retaining the original interval',()=>{
  const modified={...term,exceptions:[{course_id:'course',schedule_index:0,kind:'cancel',original_day:'2027-01-04',version:1},{course_id:'course',schedule_index:0,kind:'move',original_day:'2027-01-18',start:'2027-01-20T10:00:00+08:00',end:'2027-01-20T11:00:00+08:00',version:1},{course_id:'course',schedule_index:0,kind:'add',start:'2027-01-25T10:00:00+08:00',end:'2027-01-25T11:00:00+08:00',version:1}]};
  const list=expandCourses([modified],at('2027-01-01Z'),at('2027-02-01Z'));
  expect(list.map(x=>x.start.toISOString())).toEqual(['2027-01-20T02:00:00.000Z','2027-01-25T02:00:00.000Z']);
  expect(expandCourses([modified],at('2027-01-20T00:00:00Z'),at('2027-01-21T00:00:00Z'))).toHaveLength(1);
 });
 it('keeps daily wall-clock time across a spring DST transition',()=>{
  const event={id:'event',version:1,details:{title:'阅读',start:'2026-03-06T14:00:00Z',end:'2026-03-06T15:00:00Z',timezone:'America/New_York',mute_care:false,repeat:{frequency:'daily' as const,until:'2026-03-09'}},exceptions:[]};
  expect(expandEvents([event],at('2026-03-06T00:00:00Z'),at('2026-03-10T00:00:00Z')).map(x=>x.start.toISOString())).toEqual(['2026-03-06T14:00:00.000Z','2026-03-07T14:00:00.000Z','2026-03-08T13:00:00.000Z','2026-03-09T13:00:00.000Z']);
 });
 it('rejects nonexistent wall-clock times and chooses the earlier repeated hour',()=>{
  expect(()=>wallInstant('2026-03-08','02:30:00.000','America/New_York')).toThrow();
  expect(wallInstant('2026-11-01','01:30:00.000','America/New_York').toISOString()).toBe('2026-11-01T05:30:00.000Z');
 });
 it('does not evaluate unrelated nonexistent times before the requested window',()=>{
  const event={id:'event',version:1,details:{title:'阅读',start:'2026-03-01T07:30:00Z',end:'2026-03-01T08:00:00Z',timezone:'America/New_York',mute_care:false,repeat:{frequency:'daily' as const,until:'2026-03-31'}},exceptions:[]};
  const list=expandEvents([event],at('2026-03-12T04:00:00Z'),at('2026-03-13T04:00:00Z'));
  expect(list.map(x=>x.start.toISOString())).toEqual(['2026-03-12T06:30:00.000Z']);
 });
 it('applies a single event exception including a move into the query window',()=>{
  const e={id:'event',version:2,details:{title:'阅读',start:'2027-01-04T10:00:00+08:00',end:'2027-01-04T11:00:00+08:00',timezone:'Asia/Shanghai',mute_care:true,repeat:{frequency:'weekly' as const,weekdays:[1],until:'2027-01-31'}},exceptions:[{occurrence_date:'2027-01-11',kind:'modify' as const,overrides:{title:'改到星期二',start:'2027-01-12T12:00:00+08:00',end:'2027-01-12T13:00:00+08:00',timezone:'Asia/Shanghai',mute_care:true}}]};
  const rows=expandEvents([e],at('2027-01-12T00:00:00Z'),at('2027-01-13T00:00:00Z'));
  expect(rows).toHaveLength(1);expect(rows[0].occurrence_date).toBe('2027-01-11');expect(rows[0].start.toISOString()).toBe('2027-01-12T04:00:00.000Z');
 });
 it('merges busy intervals, clips them and treats adjacent periods as nonconflicting',()=>{
  const a={start:at('2027-01-04T00:00:00Z'),end:at('2027-01-04T01:00:00Z')},b={start:a.end,end:at('2027-01-04T02:00:00Z')};
  expect(overlaps(a,b)).toBe(false);
  const result=gaps(at('2027-01-04T00:00:00Z'),at('2027-01-04T04:00:00Z'),[a,b,{start:at('2027-01-04T01:30:00Z'),end:at('2027-01-04T03:00:00Z')}],30);
  expect(result.map(p=>[p.start.toISOString(),p.end.toISOString()])).toEqual([['2027-01-04T03:00:00.000Z','2027-01-04T04:00:00.000Z']]);
 });
 it('validates slots, recurrence weekdays and mutually incompatible rule fields',()=>{
  expect(termSchema.safeParse({...term.details,slots:[{slot:1,start:'09:00',end:'08:00'}]}).success).toBe(false);
  const e={title:'阅读',start:'2027-01-04T10:00:00+08:00',end:'2027-01-04T11:00:00+08:00',timezone:'Asia/Shanghai',mute_care:false};
  expect(eventInputSchema.safeParse({...e,end:e.start}).success).toBe(false);
  expect(eventInputSchema.safeParse({...e,repeat:{frequency:'weekly',weekdays:[8]}}).success).toBe(false);
  expect(eventInputSchema.safeParse({...e,repeat:{frequency:'daily',weekdays:[1]}}).success).toBe(false);
 });
});
