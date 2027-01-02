import {it,expect} from 'vitest';
import {existsSync} from 'node:fs';
it('API08 supplies strict filter and banked millisecond clock primitives',async()=>{expect(existsSync('src/activity/schemas.ts')).toBe(true);const s=await import('../src/activity/schemas');expect(s.filtersSchema.safeParse({location:'moon'}).success).toBe(false);expect(s.filtersSchema.safeParse({available_minutes:0}).success).toBe(false);expect(s.elapsedMilliseconds(500,new Date(1000),new Date(2500))).toBe(2000);expect(()=>s.elapsedMilliseconds(0,new Date(2000),new Date(1000))).toThrow();});
import {direction} from '../src/activity/catalog';
it('D02 stable writing/drawing IDs are explicit creative interests',()=>{expect(direction('creative',['writing'])).toBe('familiar');expect(direction('creative',['drawing'])).toBe('familiar');expect(direction('music',['unknown-music-story'])).toBe('discovery');});
import {matches} from '../src/activity/catalog';
it('template filtering combines duration and every structured restriction',()=>{const t:any={duration_min:5,constraints:{location:'indoor',intensity:'low',social_mode:'solo',energy_level:'any'}};expect(matches(t,{available_minutes:5,location:'indoor',intensity:'low',social_mode:'solo',energy_level:'high'})).toBe(true);for(const f of [{available_minutes:4},{location:'outdoor'},{intensity:'high'},{social_mode:'group'}])expect(matches(t,f as any)).toBe(false);});
it('clock primitives preserve fractional banked time and reject overflow',async()=>{const {elapsedMilliseconds}=await import('../src/activity/schemas');expect(elapsedMilliseconds(10500,new Date(1000),new Date(6500))).toBe(16000);expect(elapsedMilliseconds(10500,null,new Date(1))).toBe(10500);expect(()=>elapsedMilliseconds(2147483647*1000,new Date(0),new Date(1000))).toThrow();});

it('history and growth count each confirmation and sum actual whole seconds per action',async()=>{
 const {ActivityActions}=await import('../src/activity/actions');
 const service=Object.assign(Object.create(ActivityActions.prototype),{clock:()=>new Date(90000)});
 const rows=[0,800,10800].map((ms,index)=>({
  id:String(index),status:'completed',planned_min:5,elapsed_ms:BigInt(ms),
  elapsed_sec:0,segment_started_at:null,snapshot:{category_id:'reading'},
 }));
 const tx={
  user_activities:{findMany:()=>rows},activity_checkins:{findUnique:()=>null},
  user_settings:{findUnique:()=>null},user_achievements:{count:()=>0},
 };
 const history=await Promise.all(rows.map(row=>service.view(tx,row)));
 expect(history.map(row=>row.elapsed_seconds)).toEqual([0,0,10]);
 expect(await service.growthInTransaction(tx,'user')).toMatchObject({completed:3,duration_seconds:10});
 expect(service.milliseconds({...rows[1],status:'paused'})).toBe(800);
 expect(service.milliseconds({...rows[1],status:'running',segment_started_at:new Date(80000)})).toBe(10800);
});
