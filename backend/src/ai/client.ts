import {z} from 'zod';
import {ApiError} from '../auth/store';
import {AiConfig} from './config';
import {serviceToken} from './auth';
export type Fetch=typeof fetch;
const version=z.string().regex(/^1\.\d+(?:\.\d+)?$/);
const health=z.object({status:z.enum(['ready','degraded'])}).strict();
const serviceVersion=z.object({protocol_version:version,service_version:z.string().min(1)}).strict();
const capabilities=z.object({protocol_version:version,capabilities:z.record(z.string(),z.boolean()),max_images:z.number().int().nonnegative(),max_context_tokens:z.number().int().positive(),block_types:z.array(z.string())}).strict();
const envelope=z.object({code:z.literal(0),message:z.string(),request_id:z.string().min(1),data:z.unknown()}).strict();
export class AiClient{
 constructor(readonly config:AiConfig,readonly request:Fetch=fetch){}
 async call(path:string,signal:AbortSignal,body?:unknown,grant?:string){
  const r=await this.request(this.config.url+'/internal/v1/'+path,{method:body===undefined?'GET':'POST',redirect:'error',signal,headers:{Authorization:'Bearer '+await serviceToken(this.config),...(body===undefined?{}:{'Content-Type':'application/json'}),...(grant?{'X-Task-Grant':grant}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(!r.ok){await r.body?.cancel();throw new ApiError(503,20001,'AI服务暂不可用');}return r;
 }
 async json(path:string,signal:AbortSignal,body?:unknown,grant?:string){
  const r=await this.call(path,signal,body,grant);if(!r.headers.get('content-type')?.toLowerCase().startsWith('application/json')){await r.body?.cancel();throw Error('Invalid AI response');}
  const reader=r.body?.getReader();if(!reader)throw Error('Invalid discovery');let size=0;const chunks:Uint8Array[]=[];
  const cancel=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});
  try{while(true){signal.throwIfAborted();const chunk=await reader.read();signal.throwIfAborted();if(chunk.done)break;size+=chunk.value.byteLength;if(size>65536)throw Error('Invalid discovery');chunks.push(chunk.value);}return envelope.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))).data;}
  finally{signal.removeEventListener('abort',cancel);await reader.cancel().catch(()=>{});reader.releaseLock();}
 }
 async discover(signal:AbortSignal){
  const h=health.parse(await this.json('health',signal)),v=serviceVersion.parse(await this.json('version',signal)),c=capabilities.parse(await this.json('capabilities',signal));
  if(h.status!=='ready'||v.protocol_version.split('.')[0]!==c.protocol_version.split('.')[0]||c.capabilities.text_chat!==true||c.capabilities.streaming!==true||!c.block_types.includes('text'))throw new ApiError(503,20001,'AI文字服务能力不可用');
  return c;
 }
}
