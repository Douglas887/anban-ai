import {Metric} from '../huawei/provider';
import {dayBounds,localDay} from './time';
export const METRICS:Metric[]=['sleep_duration','heart_rate','steps','activity_duration'];
export const UNITS:Record<Metric,string>={sleep_duration:'min',heart_rate:'bpm',steps:'steps',activity_duration:'min'};
export type Status='available'|'partial'|'missing'|'outdated'|'insufficient_data'|'incomparable';
export type HealthValue={metric:Metric;unit:string;status:Status;source:string;value?:number;measured_at?:string;synced_at?:string};
export type Observation={id:string;metric:Metric;start:Date;end?:Date;value:number;correctedValue?:number;invalid?:boolean;broken?:boolean;source:string;authorizationId:string;generation:number;syncedAt:Date};
export type Coverage={metric:Metric;authorizationId:string;generation:number;from:Date;to:Date};
const rounded=(n:number)=>Math.round(n*10000)/10000;
export function applies(row:Observation,day:string,tz:string){
 const {start,end}=dayBounds(day,tz);
 if(!row.end&&row.metric!=='heart_rate')return localDay(row.start,tz)===day;
 return row.metric==='sleep_duration'?localDay(row.end!,tz)===day:row.metric==='heart_rate'?+row.start>=+start&&+row.start<+end:+row.start<+end&&!!row.end&&+row.end>+start;
}
export function windowCovered(rows:Observation[],coverage:Coverage[],metric:Metric,start:Date,end:Date){
 return [...new Set(rows.map(r=>r.authorizationId+':'+r.generation))].every(key=>{
  let through=+start;
  const windows=coverage.filter(c=>c.metric===metric&&c.authorizationId+':'+c.generation===key).sort((a,b)=>+a.from-+b.from);
  for(const c of windows){if(+c.from>through)break;through=Math.max(through,+c.to);}
  return through>=+end;
 });
}
export function summarizeMetric(day:string,tz:string,metric:Metric,observations:Observation[],coverage:Coverage[],now:Date){
 const {start,end}=dayBounds(day,tz),rows=observations.filter(r=>r.metric===metric&&applies(r,day,tz)&&!r.invalid);
 const reading:HealthValue={metric,unit:UNITS[metric],status:'missing',source:rows.length?[...new Set(rows.map(r=>r.source))].sort().join(','):'none'};
 if(!rows.length)return {reading,count:0};
 reading.measured_at=new Date(Math.max(...rows.map(r=>+(r.end??r.start)))).toISOString();
 reading.synced_at=new Date(Math.max(...rows.map(r=>+r.syncedAt))).toISOString();
 let invalid=rows.some(r=>r.broken||!Number.isFinite(r.correctedValue??r.value)||(r.correctedValue??r.value)<0);
 if(metric==='heart_rate')invalid ||= rows.some(r=>(r.correctedValue??r.value)<=0);
 else{
  const sorted=[...rows].sort((a,b)=>+a.start-+b.start);
  invalid ||= sorted.some((r,i)=>!r.end||+r.end<=+r.start||(metric!=='steps'&&(r.correctedValue??r.value)>(+r.end-+r.start)/60000)||i>0&&+r.start<+sorted[i-1].end!);
  if(metric!=='sleep_duration')invalid ||= rows.some(r=>+r.start<+start||!!r.end&&+r.end>+end);
 }
 if(invalid){reading.status='incomparable';return {reading,count:rows.length};}
 const values=rows.map(r=>r.correctedValue??r.value),sum=values.reduce((a,b)=>a+b,0);
 reading.value=rounded(metric==='heart_rate'?sum/rows.length:sum);
 reading.status=+end<=+now&&windowCovered(rows,coverage,metric,start,end)?'available':'partial';
 return {reading,count:rows.length};
}
export function summarizeDay(day:string,tz:string,rows:Observation[],coverage:Coverage[],now:Date){
 return {day,values:METRICS.map(metric=>summarizeMetric(day,tz,metric,rows,coverage,now).reading)};
}
export function aggregation(metric:Metric){return metric==='heart_rate'?'weighted_mean':metric==='sleep_duration'?'mean':'sum';}
export function aggregateValues(metric:Metric,points:{reading:HealthValue;count:number}[]):HealthValue{
 const valid=points.filter(p=>p.reading.value!==undefined),source=[...new Set(valid.map(p=>p.reading.source))].sort().join(',')||'none';
 const result:HealthValue={metric,unit:UNITS[metric],status:'missing',source};
 if(points.some(p=>p.reading.status==='incomparable'))return {...result,status:'incomparable'};
 if(!valid.length)return result;
 const total=metric==='heart_rate'?valid.reduce((n,p)=>n+p.reading.value!*p.count,0):valid.reduce((n,p)=>n+p.reading.value!,0);
 const divisor=metric==='heart_rate'?valid.reduce((n,p)=>n+p.count,0):metric==='sleep_duration'?valid.length:1;
 result.value=rounded(total/divisor);result.status=points.every(p=>p.reading.status==='available')?'available':'partial';return result;
}
