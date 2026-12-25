import {createHash,randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {CalendarAccess,Tx,canonical,json} from '../calendar/access';
export const changed=():never=>{throw new ApiError(409,16001,'记忆或候选已变更，请重新获取');};
export class MemoryAccess extends CalendarAccess{
 constructor(db:PrismaClient,auth:AuthService,readonly clock:()=>Date){super(db,auth);}
 // Compare history with the same MySQL clock and precision as messages.created_at.
 async historyBoundary(tx:Tx){
  const [row]=await tx.$queryRaw<Array<{cutoff:Date}>>`SELECT CURRENT_TIMESTAMP(3) AS cutoff`;
  return row.cutoff;
 }
 async tombstone(tx:Tx,user:string,kind:string,id:string){await tx.idempotency_records.updateMany({where:{user_id:user,resource_kind:kind,resource_id:id},data:{result:json({deleted:true})}});}
 async mutate(token:string,operation:string,key:string,input:unknown,prepare:(tx:Tx,user:string)=>Promise<void>,fn:(tx:Tx,user:string)=>Promise<{data:unknown;kind:string;id:string}>){
  const actor=await this.auth.authorize(token),digest=createHash('sha256').update(canonical(input)).digest('hex');
  return this.user(actor.id,async tx=>{await prepare(tx,actor.id);const old=await tx.idempotency_records.findUnique({where:{user_id_operation_idem_key:{user_id:actor.id,operation,idem_key:key}}});
   if(old){if(old.request_digest!==digest||+old.expires_at<=+this.clock()||(old.result as any)?.deleted)throw new ApiError(409,90002,'幂等标识已使用或过期');return old.result;}
   const r=await fn(tx,actor.id),data=json(r.data);await tx.idempotency_records.create({data:{id:randomUUID(),user_id:actor.id,operation,idem_key:key,request_digest:digest,result:data,resource_kind:r.kind,resource_id:r.id,expires_at:new Date(+this.clock()+86400000)}});return data;
  },actor);
 }
}
