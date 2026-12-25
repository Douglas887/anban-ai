import {randomUUID} from 'node:crypto';
import {ActivityService} from '../activity/service';
import {json} from '../calendar/access';
import {CareService,SourceResolver} from './care';

const code='action_due';
// A pause, switch, resume, completion or cancellation changes the version.
export const actionSources=new Map<string,SourceResolver>([[code,async(tx,user,source)=>
 tx.user_activities.findFirst({
  where:{id:source.id,user_id:user,status:'running',version:source.version},
  select:{id:true,version:true,segment_started_at:true,planned_min:true}
 })
]]);

export async function installActionCare(care:CareService,activity:ActivityService){
 await care.db.care_rules.upsert({where:{code},update:{},create:{
  id:randomUUID(),code,trigger_kind:code,conditions:{}
 }});
 activity.onRunning=async(tx,actor,row)=>{
  const settings=await tx.user_settings.findUnique({where:{user_id:actor.id}});
  if(!settings?.care_enabled||!Array.isArray(settings.care_types)||!settings.care_types.includes(code)||
     !row.segment_started_at||row.user_id!==actor.id)return;
  const rule=await tx.care_rules.findUnique({where:{code}});
  if(!rule?.enabled||rule.trigger_kind!==code)return;
  const remaining=row.planned_min*60000-Number(row.elapsed_ms);
  if(remaining<=0)return;
  const due_at=new Date(+row.segment_started_at+remaining);
  if(settings.paused_until&&+settings.paused_until>+due_at)return;
  await tx.care_tasks.create({data:{
   id:randomUUID(),user_id:actor.id,rule_id:rule.id,event_key:row.id+'/'+row.version,
   source:json({kind:code,id:row.id,version:row.version}),actor:json(actor),
   due_at,expires_at:new Date(+due_at+300000),care_version:settings.care_version
  }});
 };
}
