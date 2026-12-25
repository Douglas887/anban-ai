import {it,expect} from 'vitest';
import {clearToolPreviews} from '../src/tools/invalidate';
function fixture(){
 const text={block_id:'text',type:'text',data:{text:'keep text'}},card=(id:string)=>({block_id:id,type:'profile_card',action_id:id,data:{fields:{bio:{after:'private-'+id}}}});
 const message={id:'message',conversation_id:'conversation',generation_task_id:'task',blocks:[text,card('A'),card('B'),card('keep')]};
 const previews=new Map(['A','B','keep'].map(id=>[id,{id,user_id:'user',status:'pending',action_id:id,arguments:{secret:id},changes:{secret:id},conflicts:[],target_snapshot:{secret:id}}]));
 const actions=new Map(['A','B','keep'].map(id=>[id,{id,status:'pending',version:1,payload:{secret:id}}]));let events=1,idem:any={secret:'copy'};
 const tx:any={
  ai_tool_previews:{findMany:async({where}:any)=>[...previews.values()].filter(p=>p.status==='pending'&&(!where.id||where.id.in.includes(p.id))).map(p=>({...structuredClone(p),action:{...structuredClone(actions.get(p.id)),message:structuredClone(message)}})),update:async({where,data}:any)=>Object.assign(previews.get(where.id)!,data)},
  message_actions:{update:async({where,data}:any)=>{const a=actions.get(where.id)!;Object.assign(a,{...data,version:a.version+(data.version?.increment??0)});}},
  messages:{update:async({data}:any)=>Object.assign(message,data)},generation_events:{deleteMany:async()=>{events=0;}},idempotency_records:{updateMany:async({data}:any)=>{idem=data.result;}},
 };
 return {tx,message,previews,actions,remaining:()=>({events,idem})};
}
it('bulk removal of two cards from one answer never restores a stale sensitive block',async()=>{
 const f=fixture();await clearToolPreviews(f.tx,'user',['A','B']);
 expect(f.message.blocks.map((b:any)=>b.action_id??b.block_id)).toEqual(['text','keep']);
 expect(JSON.stringify(f.message)).not.toContain('private-A');expect(JSON.stringify(f.message)).not.toContain('private-B');
 for(const id of ['A','B']){expect(f.previews.get(id)).toMatchObject({status:'invalid',arguments:{},changes:{},target_snapshot:{}});expect(f.actions.get(id)).toMatchObject({status:'invalid',payload:{},version:2});}
 expect(f.remaining()).toEqual({events:0,idem:{deleted:true}});
 const state=structuredClone(f.message);await clearToolPreviews(f.tx,'user',['A','B']);expect(f.message).toEqual(state);expect(f.actions.get('A')?.version).toBe(2);
});
it('partial and sequential invalidation preserve unaffected cards and text',async()=>{
 const f=fixture();await clearToolPreviews(f.tx,'user',['A']);expect(f.message.blocks.map((b:any)=>b.action_id??b.block_id)).toEqual(['text','B','keep']);expect(f.actions.get('B')).toMatchObject({status:'pending',version:1});
 await clearToolPreviews(f.tx,'user',['B']);expect(f.message.blocks.map((b:any)=>b.action_id??b.block_id)).toEqual(['text','keep']);expect(f.previews.get('keep')).toMatchObject({status:'pending',arguments:{secret:'keep'}});
});
