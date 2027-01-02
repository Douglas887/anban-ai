import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import {direction,matches,templateView} from '../activity/catalog';
import {activityCandidate} from '../activity/chat-cards';
import {ActivityProvider} from '../activity/recommendations';
import {Filters} from '../activity/schemas';
import {ApiError} from '../auth/store';
import {taskToken} from './auth';
import {AiClient,Fetch} from './client';
import {AiConfig} from './config';

const candidates=z.array(activityCandidate).max(3);

export class AiActivityProvider implements ActivityProvider {
 private readonly client:AiClient;
 constructor(private readonly config:AiConfig,private readonly db:PrismaClient,request:Fetch=fetch){
  this.client=new AiClient(config,request);
 }

 async recommend(filters:Filters,context:{userId:string;feedback:unknown[];topics?:string[]}):ReturnType<ActivityProvider['recommend']>{
  const interests=filters.interests??(await this.db.user_interests.findMany({
   where:{user_id:context.userId},include:{interest:true},
  })).flatMap(x=>[x.interest_id,x.interest?.name??x.custom_name].filter((v):v is string=>!!v));
  if(filters.interests===undefined)interests.push(...context.topics??[]);
  const rows=await this.db.activity_templates.findMany({where:{enabled:true},orderBy:{id:'asc'}});
  const templates=rows.filter(t=>matches(t,filters)&&
   (filters.explore_new!==false||direction(t.category_id,interests)!=='discovery')).map(templateView);
  if(!templates.length)return [];

  // Supply the catalog directly. This task grants no access to API12 or raw feedback.
  const task_id=randomUUID(),signal=AbortSignal.timeout(110000);
  const body={
   context:{task_id,now:new Date().toISOString(),timezone:(await this.db.user_settings.findUnique({where:{user_id:context.userId}}))?.timezone??'Asia/Shanghai',tools:[],
    ...(filters.interests===undefined&&interests.length?{preferences:interests}:{})},
   filters,templates,
  };
  try{
   const grant=await taskToken(this.config,{sub:context.userId,task_id,grant_version:1,expires_at:Date.now()+120000});
   const data=await this.client.json('activities/recommend',signal,body,grant);
   const seen=new Set<string>();
   return candidates.parse(data).map(item=>{
    const found=templates.filter(t=>t.title===item.title&&t.category_id===item.category_id&&
     t.duration_minutes===item.duration_minutes);
    if(found.length!==1||seen.has(found[0].id))throw Error('Invalid template match');
    const t=found[0];
    seen.add(t.id);
    return {template_id:t.id,direction:direction(t.category_id,interests),rationale:item.rationale} as const;
   });
  }catch{
   if(signal.aborted)throw new ApiError(504,20004,'AI推荐超时');
   throw new ApiError(503,20001,'AI推荐服务暂不可用');
  }
 }
}
