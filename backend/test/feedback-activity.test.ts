import {it,expect} from 'vitest';
import {ActivityService} from '../src/activity/service';
it('async recommendations receive authorized feedback and reject stale revision before storing',async()=>{let revision=1,stored=false,context:any;const feedback:any={snapshot:async()=>({version:revision,enabled:true,records:[{id:'private-feedback'}]}),verify:async(_tx:any,_u:any,v:number)=>{if(v!==revision)throw Error('stale');}};const tx:any={user_interests:{findMany:async()=>[]},activity_templates:{findMany:async()=>[]},activity_recommendations:{create:async()=>{stored=true;}}};const s=new (ActivityService as any)({}, {authorize:async()=>({id:'u'})},{},()=>new Date(),{recommend:async(_input:any,c:any)=>{context=c;revision++;return [];}},feedback);s.access.read=async(_t:any,fn:any)=>fn({idempotency_records:{findUnique:async()=>null}},'u');s.access.user=async(_id:any,fn:any)=>fn(tx);s.access.write=async(_t:any,_o:any,_k:any,_i:any,fn:any)=>fn(tx,'u');await expect(s.recommend('token',{description:'need activities'},'key')).rejects.toThrow();expect(context.feedback[0].id).toBe('private-feedback');expect(stored).toBe(false);});

import {FeedbackService} from '../src/feedback/service';
it('ranks a confirmed authorized interest without putting feedback text in the rationale',async()=>{
 let enabled=true,allowed=true;
 const tx:any={
  users:{findUniqueOrThrow:()=>({feedback_version:3})},
  user_settings:{findUnique:()=>({feedback_use:enabled})},
  memory_candidates:{findMany:({where}:any)=>{
   expect(where.status).toBe('confirmed');
   expect(where.feedback).toMatchObject({user_id:'u',allow_personalization:true,deleted_at:null});
   return allowed?[{confirmed_memory_id:'m',source_version:2,feedback:{version:2}}]:[];
  }},
  user_interests:{findMany:()=>[]},
  activity_templates:{findMany:()=>['music','reading'].map(id=>({id,title:id,category_id:id,duration_min:5,constraints:{location:'indoor'}}))},
  activity_recommendations:{create:({data}:any)=>data},
  idempotency_records:{findUnique:()=>null},
 };
 const memory:any={snapshot:()=>({version:4,valid_until:null,memories:[
  {id:'m',source:'feedback',category:'interest',content:'喜欢室内阅读'},
  {id:'x',source:'feedback',category:'interest',content:'喜欢摄影'},
 ]})};
 const service=new (ActivityService as any)({}, {},{},()=>new Date(),undefined,new FeedbackService({} as any,{} as any,memory));
 service.access.read=(_:string,fn:Function)=>fn(tx,'u');
 service.access.write=(_t:string,_o:string,_k:string,_i:unknown,fn:Function)=>fn(tx,'u');
 const first=async(filters={})=>(await service.recommend('token',{available_minutes:5,...filters},'key'))[0].activity;
 expect(await first()).toMatchObject({direction:'familiar',category_id:'reading'});
 expect((await first()).rationale).toContain('5');
 expect((await first()).rationale).not.toMatch(/模板|室内阅读/);
 expect((await first({interests:['music']})).category_id).toBe('music');
 enabled=false;
 expect((await first()).direction).toBe('discovery');
 enabled=true;allowed=false;
 expect((await first()).direction).toBe('discovery');
});
