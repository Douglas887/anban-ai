import {it,expect} from 'vitest';
import {ToolQueries} from '../src/tools/queries';
import {ToolsService} from '../src/tools/service';
import {TaskScope} from '../src/tools/auth';
const scope=(start='2026-12-02',end=start):TaskScope=>({tools:[],metrics:['steps'],memory_ids:[],allow_details:true,start_date:start,end_date:end});
const tx={user_settings:{findUnique:async()=>({timezone:'Asia/Shanghai'})}} as any;
const args={start_date:'2026-12-02',end_date:'2026-12-02'};
function fixture(opts:{exception?:any;events?:any[];readings?:any[];termTimezone?:string}={}){
 let reads=0;
 const health={baselineRows:async()=>{reads++;return [{mean:42}];},trendsInTransaction:async()=>{reads++;return {aggregation:'daily',baselines:[{mean:42}]};},readingsInTransaction:async()=>({items:opts.readings??[],has_more:false})} as any;
 const calendar={allTerms:async()=>[{id:'term',version:1,details:{name:'term',starts_on:'2026-12-01',weeks:4,timezone:opts.termTimezone??'Asia/Shanghai',slots:[]},courses:[{id:'course',course:{name:'Course',times:[{weekday:2,first_slot:1,last_slot:1,weeks:[1,2,3]}]}}],exceptions:opts.exception?[opts.exception]:[]}],eventsInTransaction:async()=>opts.events??[]} as any;
 return {queries:new ToolQueries({} as any,health,calendar,{} as any,{} as any,{} as any),reads:()=>reads};
}
it.each(['get_health_baselines','get_health_trends'])('%s rejects a baseline whose preceding 30 days are not granted before reading health sources',async(name)=>{
 const f=fixture();await expect(f.queries.run(tx,'owner',name,name==='get_health_baselines'?{date:'2026-12-02',metric:'steps'}:{...args,metric:'steps'},scope())).rejects.toMatchObject({status:403});expect(f.reads()).toBe(0);
});
it.each(['get_health_baselines','get_health_trends'])('%s accepts a narrow query within a grant covering the full baseline',async(name)=>{
 const f=fixture();await expect(f.queries.run(tx,'owner',name,name==='get_health_baselines'?{date:'2026-12-02',metric:'steps'}:{...args,metric:'steps'},scope('2026-11-02','2026-12-02'))).resolves.toBeDefined();expect(f.reads()).toBe(1);
});
const moved=(original_day:string,start:string,end:string)=>({course_id:'course',schedule_index:0,kind:'move',original_day,start,end,version:1,location:'Private room'});
it.each([
 moved('2026-12-01','2026-12-20T09:00:00+08:00','2026-12-20T10:00:00+08:00'),
 moved('2026-12-20','2026-12-01T09:00:00+08:00','2026-12-01T10:00:00+08:00')
])('rejects either movement direction across the grant without disclosing fields',async(exception)=>{
 const f=fixture({exception});await expect(f.queries.run(tx,'owner','get_timetable',{semester_id:'term',start_date:'2026-12-01',end_date:'2026-12-02'},scope('2026-12-01','2026-12-02'))).rejects.toMatchObject({status:403});
});
it('uses term timezone for an overnight move and keeps its course linked when origin is outside query but inside grant',async()=>{
 const exception=moved('2026-12-01','2026-12-01T23:00:00-05:00','2026-12-02T01:00:00-05:00');const f=fixture({exception,termTimezone:'America/New_York'});
 const r=await f.queries.run(tx,'owner','get_timetable',{semester_id:'term',start_date:'2026-12-01',end_date:'2026-12-01'},scope('2026-12-01','2026-12-02')) as any;expect(r.exceptions).toHaveLength(1);expect(r.courses.map((c:any)=>c.id)).toContain('course');
 const reverse=fixture({exception:moved('2026-12-01','2026-12-08T09:00:00-05:00','2026-12-08T10:00:00-05:00'),termTimezone:'America/New_York'});
 const r2=await reverse.queries.run(tx,'owner','get_timetable',{semester_id:'term',start_date:'2026-12-08',end_date:'2026-12-08'},scope('2026-12-01','2026-12-08')) as any;expect(r2.exceptions).toHaveLength(1);expect(r2.courses.map((c:any)=>c.id)).toContain('course');
});
it('rejects a term-local overnight target beyond its grant even when user-local dates fit',async()=>{
 const f=fixture({exception:moved('2026-12-01','2026-12-01T23:00:00-05:00','2026-12-02T01:00:00-05:00'),termTimezone:'America/New_York'});
 await expect(f.queries.run(tx,'owner','get_timetable',{semester_id:'term',start_date:'2026-12-01',end_date:'2026-12-01'},scope('2026-12-01'))).rejects.toMatchObject({status:403});
});
it.each(['2026-12-01T23:00:00+08:00','2026-12-02T23:00:00+08:00'])('rejects overlapping full event intervals crossing either grant edge: %s',async(start)=>{
 const end=start.includes('12-01')?'2026-12-02T01:00:00+08:00':'2026-12-03T01:00:00+08:00';const f=fixture({events:[{id:'event',version:1,occurrence_date:'2026-12-02',details:{title:'Private',start,end,timezone:'Asia/Shanghai',mute_care:false}}]});
 await expect(f.queries.run(tx,'owner','get_personal_events',args,scope())).rejects.toMatchObject({status:403});
});
it('allows a full event ending exactly at the grant exclusive midnight, even for a narrower query',async()=>{
 const f=fixture({events:[{id:'event',version:1,occurrence_date:'2026-12-02',details:{title:'Allowed',start:'2026-12-01T23:00:00+08:00',end:'2026-12-03T00:00:00+08:00',timezone:'Asia/Shanghai',mute_care:false}}]});
 expect(await f.queries.run(tx,'owner','get_personal_events',args,scope('2026-12-01','2026-12-02'))).toHaveLength(1);
});
it.each(['2026-11-01T23:00:00+08:00','2026-12-02T23:00:00+08:00'])('rejects raw health interval crossing the wider baseline grant: %s',async(start)=>{
 const end=start.includes('11-01')?'2026-12-02T01:00:00+08:00':'2026-12-03T01:00:00+08:00';const f=fixture({readings:[{id:'record',start,end,value:{value:99}}]});
 await expect(f.queries.run(tx,'owner','get_health_trends',{...args,metric:'steps',include_details:true},scope('2026-11-02','2026-12-02'))).rejects.toMatchObject({status:403});
});
it('allows full health intervals ending at exclusive midnight without clipping values',async()=>{
 const reading={id:'record',start:'2026-12-01T23:00:00+08:00',end:'2026-12-03T00:00:00+08:00',value:{value:99}},f=fixture({readings:[reading]});const r=await f.queries.run(tx,'owner','get_health_trends',{...args,metric:'steps',include_details:true},scope('2026-11-02','2026-12-02')) as any;expect(r.details.items).toEqual([reading]);
});
it('distinguishes authenticated unknown tools from known tools lacking permission',()=>{
 const service=new ToolsService({} as any,{} as any,{} as any);expect(()=>service['allowed']('unknown_tool',scope())).toThrowError(expect.objectContaining({status:422,code:20003}));expect(()=>service['allowed']('get_user_profile',scope())).toThrowError(expect.objectContaining({status:403,code:20002}));
});
it('selects target-only overnight movement in term timezone rather than user timezone',async()=>{
 const f=fixture({exception:moved('2026-12-08','2026-12-01T23:00:00-05:00','2026-12-02T01:00:00-05:00'),termTimezone:'America/New_York'});
 const r=await f.queries.run(tx,'owner','get_timetable',{semester_id:'term',start_date:'2026-12-01',end_date:'2026-12-01'},scope('2026-12-01','2026-12-08')) as any;expect(r.exceptions).toHaveLength(1);expect(r.courses.map((c:any)=>c.id)).toContain('course');
});
