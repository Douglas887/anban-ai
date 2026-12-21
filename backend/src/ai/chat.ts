import {z} from 'zod';
import {ChatContext,ChatProvider} from '../chat/generation';
import {ApiError} from '../auth/store';
import {AiConfig} from './config';
import {AuthorizeTask,taskToken} from './auth';
import {AiClient,Fetch} from './client';
import {parseSse,protocolError} from './sse';
const id=z.string().min(1).max(80);
const generation=z.object({generation_id:z.string().min(1)}).strict();
const delta=z.object({block_id:id,text:z.string().min(1).max(64000)}).strict();
const block=z.object({block_id:id,type:z.literal('text'),data:z.object({text:z.string().min(1).max(64000)}).strict()}).strict();
export class AiChatProvider implements ChatProvider{
 readonly images=false;readonly client:AiClient;
 constructor(readonly config:AiConfig,readonly authorize:AuthorizeTask,request:Fetch=fetch){this.client=new AiClient(config,request);}
 async *generate(context:ChatContext,signal:AbortSignal):AsyncGenerator<unknown>{
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;let body:ReadableStream<Uint8Array>|undefined;
  const cleanup=()=>{if(timer)clearTimeout(timer);signal.removeEventListener('abort',abort);controller.signal.removeEventListener('abort',cleanup);if(body&&!body.locked)void body.cancel().catch(()=>{});};
  const abort=()=>{controller.abort();cleanup();};signal.addEventListener('abort',abort,{once:true});controller.signal.addEventListener('abort',cleanup,{once:true});timer=setTimeout(abort,120000);timer.unref();
  try{
   signal.throwIfAborted();if(context.images?.length)throw new ApiError(503,20001,'图片理解能力尚未接入');
   await this.client.discover(controller.signal);
   const authority=await this.authorize(context.task_id,context.attempt??0);controller.signal.throwIfAborted();if(authority.task_id!==context.task_id||authority.grant_version!==context.attempt)protocolError();
   clearTimeout(timer);timer=setTimeout(abort,Math.max(1,Math.min(authority.expires_at-Date.now(),120000)));timer.unref();
   const memories=context.memories?.map(({id,content,category,source,confirmed_at,valid_until,status,version})=>({id,content,category,source,confirmed_at,...(valid_until?{valid_until}:{}),status,version}));
   const request={context:{task_id:context.task_id,now:context.now,timezone:context.timezone,tools:[],...(memories?{memories}:{})},history:context.history.filter(turn=>turn.text.trim()).map(({role,text})=>({role,text})),input:{role:'user',text:context.input.text}};
   const response=await this.client.call('chat',controller.signal,request,await taskToken(this.config,authority));body=response.body??undefined;
   if(!body||!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream'))protocolError();
   let seq=0,started=false;const finalized=new Set<string>();
   for await(const event of parseSse(body!,controller.signal)){
    if(event.id!==++seq)protocolError();
    if(!started){if(event.event!=='start'||!generation.safeParse(event.data).success||(event.data as any).generation_id!==context.task_id)protocolError();started=true;continue;}
    if(event.event==='delta'){const value=delta.safeParse(event.data);if(!value.success)return protocolError();if(finalized.has(value.data.block_id))protocolError();yield {type:'delta',...value.data};}
    else if(event.event==='block'){const value=block.safeParse(event.data);if(!value.success)return protocolError();if(finalized.has(value.data.block_id))protocolError();finalized.add(value.data.block_id);yield {type:'block',block_id:value.data.block_id,block_type:'text',data:value.data.data};}
    else if(event.event==='done'){if(!generation.safeParse(event.data).success||(event.data as any).generation_id!==context.task_id||!finalized.size)protocolError();abort();yield {type:'done'};return;}
    else if(event.event==='error'||event.event==='cancelled')throw new ApiError(502,20002,'AI生成未完成');else protocolError();
   }throw new ApiError(502,20002,'AI生成流提前结束');
  }catch(error){if(error instanceof ApiError)throw error;throw new ApiError(503,20001,'AI服务暂不可用');}finally{abort();}
 }
}
