import {Tx,json} from '../calendar/access';
// Payload erasure runs in the caller's existing user-lock transaction.
export async function clearToolPreviews(tx:Tx,user:string,ids?:string[]){
 const rows=await tx.ai_tool_previews.findMany({
  where:{user_id:user,status:'pending',...(ids?{id:{in:ids}}:{})},
  include:{action:{include:{message:true}}},
 });
 type Message=NonNullable<(typeof rows)[number]['action']>['message'];
 const affectedMessages=new Map<string,{message:Message;actionIds:Set<string>}>();
 for(const p of rows){
  await tx.ai_tool_previews.update({where:{id:p.id},data:{status:'invalid',arguments:json({}),changes:json({}),conflicts:json([]),target_snapshot:json({})}});
  if(!p.action)continue;
  await tx.message_actions.update({where:{id:p.action.id},data:{status:'invalid',payload:json({}),version:{increment:1}}});
  const message=p.action.message;
  const affected=affectedMessages.get(message.id)??{message,actionIds:new Set<string>()};
  affected.actionIds.add(p.action.id);
  affectedMessages.set(message.id,affected);
 }
 // All included message snapshots precede these writes. Filter each snapshot once
 // against every affected action so a later preview cannot restore an earlier card.
 for(const {message,actionIds} of affectedMessages.values()){
  const blocks=Array.isArray(message.blocks)?message.blocks.filter(block=>{
   if(!block||typeof block!=='object'||Array.isArray(block))return true;
   return typeof block.action_id!=='string'||!actionIds.has(block.action_id);
  }):[];
  await tx.messages.update({where:{id:message.id},data:{blocks:json(blocks)}});
  await tx.generation_events.deleteMany({where:{task_id:message.generation_task_id??''}});
  await tx.idempotency_records.updateMany({where:{user_id:user,operation:{in:['chat.action.confirm','chat.action.reject']},resource_id:message.conversation_id},data:{result:json({deleted:true})}});
 }
}
