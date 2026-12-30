import {ToolCards} from './tools/cards';
import {readToolsConfig} from './tools/config';
import {ToolsService} from './tools/service';
import {ToolQueries} from './tools/queries';
import {NotificationService} from './notifications/service';
import {CareService} from './notifications/care';
import {CareScheduler} from './notifications/queue';
import {PushService,TokenCipher} from './notifications/push';
import {FeedbackService} from './feedback/service';
import {ActivityService} from './activity/service';
import {MemoryService} from './memory/service';
import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { Module } from '@nestjs/common';
import { config,Infrastructure } from './infra';
import { MysqlStore } from './database/store';
import { AuthService } from './auth/service';
import { createModule,createUpdateModule,configure } from './app';
import {UpdateService} from './updates/service';
import {readOrigin} from './updates/policy';
import {ProfileService} from './profiles/service';
import {HuaweiService} from './huawei/service';
import {HuaweiOAuth,huaweiConfig} from './huawei/provider';
import {HealthService} from './health/service';
import {CalendarService} from './calendar/service';
import {ChatService} from './chat/service';
import {FileService} from './files/service';
import {readAiConfig} from './ai/config';
import {AiChatProvider} from './ai/chat';
import {actionSources,installActionCare} from './notifications/action-care';
import {AiJobs} from './ai/jobs';
import {AiActivityProvider} from './ai/activity';
import {startLocalAi} from './ai/local';
import {resolve} from 'node:path';
async function main(){
 const c=config(process.env),aiConfig=readAiConfig(process.env),toolsConfig=readToolsConfig(process.env),infra=new Infrastructure(c.REDIS_URL);
 let huawei:HuaweiService|undefined;
 let calendar:CalendarService|undefined;
 let chat:ChatService|undefined;
 let careQueue:CareScheduler|undefined;
 let stopAi:(()=>void)|undefined;
 try{
  await infra.ready();
  const enableCatalog=process.env.AI_CHAT_ACTIVITY_TEMPLATES_ENABLED==='true';
  if(process.env.AI_LOCAL_AUTOSTART==='true'){
   if(!aiConfig||(enableCatalog&&!toolsConfig))throw Error('Missing local AI configuration');
   stopAi=await startLocalAi(aiConfig,c.PORT,toolsConfig);
  }
  const auth=new AuthService(new MysqlStore(infra.db),c.JWT_SECRET);
  const health=new HealthService(infra.db,auth);
  huawei=new HuaweiService(infra.db,auth,infra.redis,new HuaweiOAuth(huaweiConfig(process.env)),undefined,(tx,input)=>health.purgeImported(tx,input));
  const jobs=aiConfig?new AiJobs(aiConfig):undefined;
  const files=new FileService(infra.db,auth,{root:process.env.FILE_STORAGE_ROOT??resolve('.local/files'),secret:c.JWT_SECRET,baseUrl:process.env.PUBLIC_API_URL??'http://127.0.0.1:'+c.PORT+'/api/v1'});
  const recognizer=process.env.AI_TIMETABLE_ENABLED==='true'?jobs?.timetable((actor,id)=>files.accessForActor(actor,id,'timetable')):undefined;
  calendar=new CalendarService(infra.db,auth,infra.redis,undefined,recognizer);
  let care:CareService;
  const memory=new MemoryService(infra.db,auth,()=>new Date(),async(tx,user,refs)=>!!care&&await care.verifyRefs(tx,user,refs));
  const feedback=new FeedbackService(infra.db,auth,memory,undefined,process.env.AI_FEEDBACK_ENABLED==='true'?jobs:undefined);
  const recommendations=aiConfig?new AiActivityProvider(aiConfig,infra.db):undefined;
  const activity=new ActivityService(infra.db,auth,calendar,undefined,recommendations,feedback);
  const careProvider=process.env.AI_CARE_ENABLED==='true'?jobs:undefined;
  care=new CareService(infra.db,auth,calendar,memory,feedback,careProvider?actionSources:undefined,careProvider);
  if(careProvider)await installActionCare(care,activity);
  const cipher=process.env.PUSH_TOKEN_KEY?new TokenCipher(Buffer.from(process.env.PUSH_TOKEN_KEY,'base64')):undefined;
  const push=new PushService(infra.db,auth,new Map(),cipher,()=>new Date(),async(tx,user,source)=>!!await care.resolve(tx,user,source),(tx,user,id)=>care.verifyDelivery(tx,user,id));
  const notifications=new NotificationService(infra.db,auth,push,()=>new Date(),care.sources);
  careQueue=new CareScheduler(care,infra.redis,push);
  const enableContext=process.env.AI_CHAT_CONTEXT_ENABLED==='true';
  const enablePreviews=process.env.AI_CHAT_PREVIEWS_ENABLED==='true';
  const aiProvider=aiConfig?new AiChatProvider(
   aiConfig,
   (id,attempt)=>tools
    ?tools.chatAuthority(id,attempt,enableCatalog,enableContext,enablePreviews)
    :chat!.aiAuthority(id,attempt),
   fetch,
   process.env.AI_CHAT_SUMMARY_ENABLED==='true'
  ):undefined;
  chat=new ChatService(infra.db,auth,infra.redis,aiProvider,()=>new Date(),(actor,id)=>files.accessForActor(actor,id),memory,feedback,care);
  if(process.env.AI_MEMORY_ENABLED==='true'){
   chat.memoryJobs=jobs;
   feedback.memoryJobs=jobs;
  }
  const profiles=new ProfileService(infra.db,auth,infra.redis,feedback);
  const tools:ToolsService|undefined=toolsConfig?new ToolsService(toolsConfig,chat,new ToolQueries(profiles,health,calendar,activity,memory,feedback)):undefined;
  if(tools){chat.toolCards=new ToolCards(tools);chat.toolScopeGuard=(tx,user,task)=>tools.verifyTaskScope(tx,user,task);}
  const updates=UpdateService.connect(infra.db,infra.redis,readOrigin(process.env));
  @Module({imports:[createModule(auth,profiles,huawei,health,calendar,chat,files,memory,activity,feedback,notifications,tools),createUpdateModule(updates),ScheduleModule.forRoot()],providers:[{provide:CareScheduler,useValue:careQueue},{provide:'infrastructure-lifecycle',useValue:{onApplicationShutdown:()=>infra.close()}}]})
  class Root{}
  const app=await NestFactory.create(Root);
  configure(app);
  app.use('/api/v1/auth',async(req:any,res:any,next:any)=>{
   if(!['POST','PATCH'].includes(req.method))return next();
   try{
    const key='anban:auth-rate:'+req.socket.remoteAddress+':'+Math.floor(Date.now()/60000);
    const count=Number(await infra.redis.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",1,key));
    if(count>30){res.setHeader('Retry-After','60');return res.status(429).json({code:90007,message:'请求过于频繁',data:null,request_id:req.requestId});}
    next();
   }catch{res.status(503).json({code:90008,message:'服务暂不可用',data:null,request_id:req.requestId});}
  });
  await app.listen(c.PORT,process.env.BIND_HOST??'127.0.0.1');
 }catch{stopAi?.();try{await careQueue?.onModuleDestroy();await chat?.onModuleDestroy();await calendar?.onModuleDestroy();await huawei?.onModuleDestroy();}finally{await infra.close();}throw Error('Backend startup failed; verify MySQL, Redis and configuration');}
}
main().catch(()=>{console.error('Backend startup failed; verify MySQL, Redis and configuration');process.exitCode=1;});
