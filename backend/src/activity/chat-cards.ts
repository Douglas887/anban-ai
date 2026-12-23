import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {Tx,json} from '../calendar/access';
import {ApiError} from '../auth/store';
import {applyEvent,Output} from '../chat/protocol';

const field=z.string().trim().min(1);
export const activityCandidate=z.object({
 title:field.max(128),category_id:field.max(64),duration_minutes:z.number().int().min(1).max(10080),
 instructions:field.max(4000),rationale:field.max(2000),
 direction:z.enum(['familiar','related','discovery']),
 intensity:field.max(64).optional(),scene:field.max(128).optional(),
 materials:z.array(field.max(128)).max(32).optional(),
}).strict();
const event=z.object({
 type:z.literal('block'),block_type:z.literal('activity_card'),
 block_id:field.max(80),data:activityCandidate,
}).strict();
export type ActivityBlock={
 type:'activity_card';block_id:string;recommendation_id:string;data:Record<string,unknown>;
};

// Keep proposals private until the generation commits. No early SSE IDs or orphan rows.
export class PendingActivities {
 private readonly pending=new Map<string,z.infer<typeof event>>();
 collect(raw:unknown,output:Output){
  const parsed=event.safeParse(raw);
  if(!parsed.success)return false;
  const id=parsed.data.block_id;
  if(this.pending.size>=5||this.pending.has(id)||output.blocks.some(b=>b.block_id===id))
   throw new ApiError(422,20003,'行动卡数量超限或标识重复');
  this.pending.set(id,parsed.data);
  return true;
 }
 async commit(tx:Tx,user:string,message:string,version:number|null,output:Output,now:Date){
  const emitted=[];
  const seen=new Set<string>();
  for(const raw of this.pending.values()){
   if(output.blocks.some(b=>b.block_id===raw.block_id))throw new ApiError(422,20003,'行动卡标识重复');
   const {title,category_id,duration_minutes,direction,rationale}=raw.data;
   const rows=await tx.activity_templates.findMany({
    where:{enabled:true,title,category_id,duration_min:duration_minutes},take:2,
   });
   const t=rows[0];
   // MySQL collation alone is not an exact match. Never guess among duplicates.
   if(rows.length!==1||t.title!==title||t.category_id!==category_id||seen.has(t.id)){
    emitted.push(applyEvent(output,raw));
    continue;
   }
   seen.add(t.id);
   const constraints=t.constraints as Record<string,unknown>;
   const snapshot={title:t.title,instructions:t.instructions,duration_minutes:t.duration_min,
    category_id:t.category_id,direction,rationale,intensity:constraints.intensity,
    scene:constraints.location,materials:constraints.materials??[]};
   const row=await tx.activity_recommendations.create({data:{
    id:randomUUID(),user_id:user,message_id:message,template_id:t.id,catalog_version:t.catalog_version,
    category_id:t.category_id,title:t.title,instructions:t.instructions,duration_min:t.duration_min,
    rationale,direction,feedback_version:version,expires_at:new Date(+now+86400000),snapshot:json(snapshot),
   }});
   emitted.push(applyEvent(output,raw,{type:'activity_card',block_id:raw.block_id,
    recommendation_id:row.id,data:snapshot}));
  }
  return emitted;
 }
}
