import {describe,it,expect} from 'vitest';
import {dayBounds,localDay,addDays} from '../src/health/time';
import {summarizeDay,aggregateValues,Observation,Coverage} from '../src/health/statistics';
import {manualSchema,correctionSchema} from '../src/health/schemas';
const at=(s:string)=>new Date(s);
const row=(metric:Observation['metric'],value:number,start:string,end?:string):Observation=>({id:start,metric,value,start:at(start),end:end?at(end):undefined,source:'huawei',authorizationId:'grant',generation:1,syncedAt:at('2026-12-15T01:00:00Z')});
const coverage:Coverage[]=[{metric:'steps',authorizationId:'grant',generation:1,from:at('2026-12-13T16:00:00Z'),to:at('2026-12-14T16:00:00Z')}];
const now=at('2026-12-16T00:00:00Z');
describe('health dates and evidence',()=>{
 it('uses actual local calendar days across DST',()=>{
  const spring=dayBounds('2026-03-08','America/New_York'),fall=dayBounds('2026-11-01','America/New_York');
  expect(+spring.end-+spring.start).toBe(23*3600000);expect(+fall.end-+fall.start).toBe(25*3600000);
  expect(localDay(at('2026-12-13T18:00:00Z'),'Asia/Shanghai')).toBe('2026-12-14');
  expect(addDays('2026-12-31',1)).toBe('2027-01-01');
 });
 it('does not turn missing observations into zeros',()=>{
  const result=summarizeDay('2026-12-14','Asia/Shanghai',[],[],now);
  expect(result.values).toHaveLength(4);expect(result.values.every(v=>v.status==='missing'&&!('value' in v))).toBe(true);
 });
 it('preserves an actual zero while requiring complete query coverage',()=>{
  const actual=row('steps',0,'2026-12-13T16:00:00Z','2026-12-14T16:00:00Z');
  expect(summarizeDay('2026-12-14','Asia/Shanghai',[actual],coverage,now).values.find(v=>v.metric==='steps')).toMatchObject({value:0,status:'available'});
  expect(summarizeDay('2026-12-14','Asia/Shanghai',[actual],[],now).values.find(v=>v.metric==='steps')).toMatchObject({value:0,status:'partial'});
 });
 it('refuses to add overlapping step windows or split midnight counts',()=>{
  const rows=[row('steps',100,'2026-12-14T01:00:00Z','2026-12-14T02:00:00Z'),row('steps',60,'2026-12-14T01:30:00Z','2026-12-14T02:30:00Z')];
  const value=summarizeDay('2026-12-14','Asia/Shanghai',rows,coverage,now).values.find(v=>v.metric==='steps')!;
  expect(value.status).toBe('incomparable');expect(value).not.toHaveProperty('value');
  const crossing=row('steps',70,'2026-12-14T15:00:00Z','2026-12-14T17:00:00Z');
  expect(summarizeDay('2026-12-14','Asia/Shanghai',[crossing],coverage,now).values.find(v=>v.metric==='steps')!.status).toBe('incomparable');
 });
 it('does not silently drop a known count whose interval end is unknown',()=>{
  const known=row('steps',100,'2026-12-13T16:00:00Z','2026-12-14T16:00:00Z'),unknown=row('steps',900,'2026-12-14T01:00:00Z');
  const result=summarizeDay('2026-12-14','Asia/Shanghai',[known,unknown],coverage,now).values.find(v=>v.metric==='steps')!;
  expect(result.status).toBe('incomparable');expect(result).not.toHaveProperty('value');
 });
 it('assigns overnight sleep to the waking day and keeps invalid entries out',()=>{
  const sleep=row('sleep_duration',480,'2026-12-13T15:00:00Z','2026-12-14T00:00:00Z');
  expect(summarizeDay('2026-12-14','Asia/Shanghai',[sleep],[],now).values.find(v=>v.metric==='sleep_duration')!.value).toBe(480);
  expect(summarizeDay('2026-12-13','Asia/Shanghai',[sleep],[],now).values.find(v=>v.metric==='sleep_duration')!.status).toBe('missing');
  sleep.invalid=true;expect(summarizeDay('2026-12-14','Asia/Shanghai',[sleep],[],now).values.find(v=>v.metric==='sleep_duration')!).not.toHaveProperty('value');
 });
 it('weights heart-rate aggregates by actual sample counts',()=>{
  const reading=(value:number)=>({metric:'heart_rate' as const,unit:'bpm',value,status:'available' as const,source:'huawei'});
  expect(aggregateValues('heart_rate',[{reading:reading(100),count:1},{reading:reading(60),count:3}]).value).toBe(70);
 });
 it('rejects malformed dates, timestamps and conflicting correction fields',()=>{
  expect(()=>dayBounds('2026-02-30','Asia/Shanghai')).toThrow();
  expect(manualSchema.safeParse({kind:'energy',at:'2026-12-14T10:00:00',user_id:'other'}).success).toBe(false);
  expect(correctionSchema.safeParse({record_id:'r',metric:'steps',kind:'note',note:'  ',version:1}).success).toBe(false);
  expect(correctionSchema.safeParse({record_id:'r',metric:'steps',kind:'invalid',value:10,version:1}).success).toBe(false);
  expect(correctionSchema.safeParse({record_id:'r',metric:'activity_duration',kind:'replace',value:0.00001,version:1}).success).toBe(false);
  expect(correctionSchema.safeParse({record_id:'r',metric:'activity_duration',kind:'replace',value:1.0001,version:1}).success).toBe(true);
 });
});
