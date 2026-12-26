import {suggestedActions} from '../chat/protocol';
import {activityCandidate} from '../activity/chat-cards';
import {z} from 'zod';
import {ChatContext,ChatProvider} from '../chat/generation';
import {ApiError} from '../auth/store';
import {AiConfig} from './config';
import {AuthorizeTask,taskToken} from './auth';
import {AiJobs} from './jobs';
import {AiClient,Fetch} from './client';
import {parseSse,protocolError} from './sse';
import {scopeSchema} from '../tools/auth';
const id=z.string().min(1).max(80);
const generation=z.object({generation_id:z.string().min(1)}).strict();
const delta=z.object({block_id:id,text:z.string().min(1).max(64000)}).strict();
const block=z.object({block_id:id,type:z.string().min(1).max(40),data:z.unknown().refine(v=>v!==undefined)}).strict();
const textData=z.object({text:z.string().min(1).max(64000)}).strict();
const progress=z.object({call_id:z.string().min(1).max(128),tool_name:z.string().min(1).max(64)}).strict();
const progressEnd=progress.extend({ok:z.boolean()}).strict();
const previewTypes={
 preview_create_event:'schedule_card',preview_update_event:'schedule_card',preview_delete_event:'schedule_card',
 preview_profile_update:'profile_card',preview_memory_update:'memory_card',preview_activity_schedule:'schedule_card',
 preview_care_settings:'profile_card',
} as const;
const card=z.object({operation:z.enum(['preview_create_event','preview_update_event','preview_delete_event','preview_profile_update','preview_memory_update','preview_activity_schedule','preview_care_settings']),preview_id:z.string().min(1).max(64),fields:z.record(z.string(),z.unknown())}).strict();
function mapBlock(raw:unknown,advertised:Set<string>,tools:string[],catalogRead:boolean){
 const parsed=block.safeParse(raw);if(!parsed.success)return protocolError();const b=parsed.data;
 if(!advertised.has(b.type))return protocolError();
 if(b.type==='text'){
  const data=textData.safeParse(b.data);if(!data.success)return protocolError();
  return {type:'block' as const,block_id:b.block_id,block_type:'text',data:data.data};
 }
 if(b.type==='suggested_actions'){
  const data=suggestedActions.safeParse(b.data);
  return {type:'block' as const,block_id:b.block_id,block_type:b.type,data:data.success?data.data:{}};
 }
 if(b.type==='activity_card'){
  const proposal=activityCandidate.safeParse(b.data);
  return {type:'block' as const,block_id:b.block_id,block_type:b.type,data:catalogRead&&proposal.success?proposal.data:{}};
 }
 if(['profile_card','memory_card','schedule_card'].includes(b.type)){
  const data=card.safeParse(b.data);if(!data.success)return protocolError();
  if(!tools.includes(data.data.operation)||previewTypes[data.data.operation]!==b.type)return protocolError();
  // The SQL preview alone supplies display fields and action credentials.
  return {type:'block' as const,block_id:b.block_id,block_type:b.type,data:{operation:data.data.operation,preview_id:data.data.preview_id,fields:{}}};
 }
 // Existing protocol handling turns unsupported blocks into safe text.
 return {type:'block' as const,block_id:b.block_id,block_type:b.type,data:{}};
}
export class AiChatProvider implements ChatProvider{
 readonly images=true;readonly client:AiClient;
 constructor(readonly config:AiConfig,readonly authorize:AuthorizeTask,request:Fetch=fetch,readonly summaries=false){this.client=new AiClient(config,request);}
 async *generate(context:ChatContext,signal:AbortSignal):AsyncGenerator<unknown>{
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;let body:ReadableStream<Uint8Array>|undefined;
  const cleanup=()=>{if(timer)clearTimeout(timer);signal.removeEventListener('abort',abort);controller.signal.removeEventListener('abort',cleanup);if(body&&!body.locked)void body.cancel().catch(()=>{});};
  const abort=()=>{controller.abort();cleanup();};signal.addEventListener('abort',abort,{once:true});controller.signal.addEventListener('abort',cleanup,{once:true});timer=setTimeout(abort,120000);timer.unref();
  try{
   signal.throwIfAborted();
   const capabilities=await this.client.discover(controller.signal);
   const images=context.images;
   if(images?.length){
    const access=z.object({url:z.url({protocol:/^https$/}),expires_at:z.iso.datetime({offset:true})}).strict();
    if(!capabilities.capabilities.image_understanding||images.length>Math.min(3,capabilities.max_images)||
       !images.every(image=>access.safeParse(image).success&&Date.parse(image.expires_at)>Date.now()))
     throw new ApiError(503,20001,'图片不可用或模型未启用图片理解');
   }
   const authority=await this.authorize(context.task_id,context.attempt??0);controller.signal.throwIfAborted();if(authority.task_id!==context.task_id||authority.grant_version!==context.attempt)protocolError();
   const authorizedScope=scopeSchema.parse(authority.scope??{});
   const tools=capabilities.capabilities.tool_calling===true?authorizedScope.tools:[];
   clearTimeout(timer);timer=setTimeout(abort,Math.max(1,Math.min(authority.expires_at-Date.now(),120000)));timer.unref();
   const memories=context.memories?.map(({id,content,category,source,confirmed_at,valid_until,status,version})=>({id,content,category,source,confirmed_at,...(valid_until?{valid_until}:{}),status,version}));
   let summary:string|undefined;
   const skipHistory=/(?:不要|别|不用|禁止|忽略|忘掉|忘记|不参考).{0,12}(?:之前|历史|记忆|前面|过去|以前|记录)/u.test(context.input.text);
   if(this.summaries&&context.prior?.length&&!images?.length&&!skipHistory&&!tools.some(t=>t.startsWith('preview_'))){
    try{
     summary=await new AiJobs(this.config,this.client.request).summary(authority.sub,context.timezone,context.prior,controller.signal);
    }catch{controller.signal.throwIfAborted();}
    await this.authorize(context.task_id,context.attempt??0);
   }
   const references=capabilities.capabilities.chat_references===true?{
    ...(tools.includes('get_timetable')&&authority.semester_id?{semester_id:authority.semester_id}:{}),
    ...(tools.includes('preview_activity_schedule')&&authority.activity_reference?{activity_reference:authority.activity_reference}:{})
   }:{};
   const request={...references,...(summary?{summary}:{}),context:{task_id:context.task_id,now:context.now,timezone:context.timezone,tools,...(memories&&!skipHistory?{memories}:{})},history:(skipHistory?[]:context.history).filter(turn=>turn.text.trim()).map(({role,text})=>({role,text})),input:{role:'user',text:context.input.text,...(images?.length?{images}:{})}};
   const response=await this.client.call('chat',controller.signal,request,await taskToken(this.config,authority));body=response.body??undefined;
   if(!body||!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream'))protocolError();
   let seq=0,started=false,catalogRead=false;const finalized=new Set<string>(),advertised=new Set(capabilities.block_types);
   const calls=new Map<string,{name:string;ended:boolean}>();
   for await(const event of parseSse(body!,controller.signal)){
    if(event.id!==++seq)protocolError();
    if(!started){if(event.event!=='start'||!generation.safeParse(event.data).success||(event.data as any).generation_id!==context.task_id)protocolError();started=true;continue;}
    if(event.event==='delta'){const value=delta.safeParse(event.data);if(!value.success)return protocolError();if(finalized.has(value.data.block_id))protocolError();yield {type:'delta',...value.data};}
    else if(event.event==='block'){const value=mapBlock(event.data,advertised,tools,catalogRead);if(finalized.has(value.block_id))protocolError();finalized.add(value.block_id);yield value;}
    else if(event.event==='tool_start'){
     const value=progress.safeParse(event.data);if(!value.success)return protocolError();
     if(!tools.includes(value.data.tool_name)||calls.has(value.data.call_id)||calls.size>=100)return protocolError();
     calls.set(value.data.call_id,{name:value.data.tool_name,ended:false});yield {type:'tool_start',...value.data};
    }
    else if(event.event==='tool_end'){
     const value=progressEnd.safeParse(event.data);if(!value.success)return protocolError();const call=calls.get(value.data.call_id);
     if(!call||call.ended||call.name!==value.data.tool_name)return protocolError();
     if(call.name==='get_activity_templates'&&value.data.ok)catalogRead=true;
     call.ended=true;yield {type:'tool_end',...value.data};
    }
    else if(event.event==='done'){if(!generation.safeParse(event.data).success||(event.data as any).generation_id!==context.task_id||!finalized.size||[...calls.values()].some(c=>!c.ended))protocolError();abort();yield {type:'done'};return;}
    else if(event.event==='error'||event.event==='cancelled')throw new ApiError(502,20002,'AI生成未完成');else protocolError();
   }throw new ApiError(502,20002,'AI生成流提前结束');
  }catch(error){if(error instanceof ApiError)throw error;throw new ApiError(503,20001,'AI服务暂不可用');}finally{abort();}
 }
}
