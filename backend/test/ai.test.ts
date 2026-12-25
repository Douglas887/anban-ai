import {describe,it,expect} from 'vitest';
import {createServer} from 'node:http';
import {jwtVerify} from 'jose';
import {readAiConfig} from '../src/ai/config';
import {AiChatProvider} from '../src/ai/chat';
import {parseSse} from '../src/ai/sse';
const env={AI_SERVICE_ENABLED:'true',AI_SERVICE_URL:'http://127.0.0.1:1234',AI_ALLOW_LOOPBACK_HTTP:'true',AI_SERVICE_SECRET:'s'.repeat(32),AI_TASK_SECRET:'t'.repeat(32)};
const context={task_id:'task',attempt:2,now:new Date().toISOString(),timezone:'Asia/Shanghai',history:[{role:'assistant',text:'过去'}],input:{role:'user' as const,text:'你好'},feedback:[{private:'secret'}],memories:[{id:'m',content:'喜欢茶',category:'preference',source:'manual',confirmed_at:new Date().toISOString(),status:'active',version:1}]};
const frame=(id:number,event:string,data:unknown)=>`id: ${id}\r\nevent: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
const wire=frame(1,'start',{generation_id:'task'})+frame(2,'delta',{block_id:'t',text:'你好'})+frame(3,'block',{block_id:'t',type:'text',data:{text:'你好'}})+frame(4,'done',{generation_id:'task'});
function stream(value:string){const bytes=new TextEncoder().encode(value);return new ReadableStream<Uint8Array>({start(c){if(bytes.length>10000)c.enqueue(bytes);else for(const byte of bytes)c.enqueue(Uint8Array.of(byte));c.close();}});}
const authority=async()=>({sub:'actual-user',task_id:'task',grant_version:2,expires_at:Date.now()+60000});
function fetcher(calls:{url:string;init?:RequestInit}[],text=wire){return async(url: string|URL|Request,init?:RequestInit)=>{calls.push({url:String(url),init});const path=String(url);return path.endsWith('/chat')?new Response(stream(text),{headers:{'Content-Type':'text/event-stream'}}):Response.json({code:0,message:'success',request_id:'test',data:path.endsWith('/health')?{status:'ready'}:path.endsWith('/version')?{protocol_version:'1.0',service_version:'test'}:{protocol_version:'1.0',capabilities:{text_chat:true,streaming:true},max_images:0,max_context_tokens:32768,block_types:['text']}});};}
describe('API11 bridge',()=>{
 it('defaults off and requires distinct credentials and HTTPS or explicit loopback',()=>{
  expect(readAiConfig({})).toBeUndefined();expect(readAiConfig({AI_SERVICE_ENABLED:'false',AI_SERVICE_URL:'bad'})).toBeUndefined();
  for(const patch of [{AI_SERVICE_SECRET:'short'},{AI_TASK_SECRET:env.AI_SERVICE_SECRET},{AI_SERVICE_URL:'http://example.com'},{AI_ALLOW_LOOPBACK_HTTP:'false'},{AI_SERVICE_URL:'https://user:pass@example.com'},{AI_SERVICE_URL:'https://example.com?token=x'},{AI_SERVICE_URL:'https://example.com/prefix'}])expect(()=>readAiConfig({...env,...patch})).toThrow();
  expect(readAiConfig(env)).toBeDefined();
 });
 it('discovers with service credentials, signs narrow task grant and maps only API11 fields',async()=>{
  const calls:{url:string;init?:RequestInit}[]=[];const provider=new AiChatProvider(readAiConfig(env)!,authority,fetcher(calls));const result=[];
  for await(const event of provider.generate(context,new AbortController().signal))result.push(event);
  expect(result).toEqual([{type:'delta',block_id:'t',text:'你好'},{type:'block',block_id:'t',block_type:'text',data:{text:'你好'}},{type:'done'}]);expect(calls).toHaveLength(4);
  for(const call of calls){expect(call.init?.redirect).toBe('error');const headers=new Headers(call.init?.headers);const {payload}=await jwtVerify(headers.get('Authorization')!.slice(7),new TextEncoder().encode(env.AI_SERVICE_SECRET));expect(payload.sub).toBe('anban-backend');if(!call.url.endsWith('/chat'))expect(headers.has('X-Task-Grant')).toBe(false);}
  const post=calls[3];const {payload}=await jwtVerify(new Headers(post.init?.headers).get('X-Task-Grant')!,new TextEncoder().encode(env.AI_TASK_SECRET));expect(payload).toMatchObject({sub:'actual-user',task_id:'task',grant_version:2,tools:[],metrics:[],allow_details:false});expect(Number(payload.exp)).toBeLessThanOrEqual(Math.floor((Date.now()+61000)/1000));
  expect(JSON.parse(post.init!.body as string)).toEqual({context:{task_id:'task',now:context.now,timezone:'Asia/Shanghai',tools:[],memories:context.memories},history:context.history,input:context.input});
 });
 it.each([frame(1,'delta',{block_id:'t',text:'bad'}),frame(1,'start',{generation_id:'other'})+wire,wire.replace('id: 2','id: 1'),wire.replace('id: 2','id: 3'),wire.replace('event: delta','event: tool_call'),wire.replace('"type":"text"','"type":"activity_card"'),wire.slice(0,wire.indexOf('id: 4')),frame(1,'start',{generation_id:'task'})+'id: 2\nevent: delta\ndata: nope\n\n',frame(1,'error',{code:10004,message:'secret upstream'})])('rejects malformed, unsupported or incomplete SSE',async(text)=>{
  const p=new AiChatProvider(readAiConfig(env)!,authority,fetcher([],text));await expect(async()=>{for await(const _ of p.generate(context,new AbortController().signal)){};}).rejects.toThrow();
 });
 it('handles comments, multiline data, CRLF and split UTF8',async()=>{
  const result=[];for await(const event of parseSse(stream(': comment\r\n\r\nid: 1\r\nevent: delta\r\ndata: {"text":\r\ndata: "你好"}\r\n\r\n')))result.push(event);expect(result).toEqual([{id:1,event:'delta',data:{text:'你好'}}]);
 });
 it('bounds upstream bytes and refuses an unterminated frame',async()=>{
  for(const text of ['data: '+'x'.repeat(262145),'id: 1\nevent: start\ndata: {}'])await expect(async()=>{for await(const _ of parseSse(stream(text))){};}).rejects.toThrow();
 });
 it('rejects aggregate wire bytes above 2MiB across individually valid small frames',async()=>{
  const frames=Array.from({length:40},(_,i)=>new TextEncoder().encode(frame(i+1,'delta',{block_id:'t',text:'x'.repeat(60000)})));
  let accepted=0;const body=new ReadableStream<Uint8Array>({start(c){for(const bytes of frames)c.enqueue(bytes);c.close();}});
  await expect(async()=>{for await(const _ of parseSse(body))accepted++;}).rejects.toMatchObject({code:20003});
  expect(accepted).toBe(34);
 });
 it('accepts 2000 valid small events and rejects the 2001st independently of byte limits',async()=>{
  const frames=Array.from({length:2001},(_,i)=>frame(i+1,'delta',{block_id:'t',text:'x'}));
  let accepted=0;for await(const _ of parseSse(stream(frames.slice(0,2000).join(''))))accepted++;expect(accepted).toBe(2000);
  accepted=0;await expect(async()=>{for await(const _ of parseSse(stream(frames.join(''))))accepted++;}).rejects.toMatchObject({code:20003});expect(accepted).toBe(2000);
 });
 it('cancels reader on abort even while suspended after yielding',async()=>{
  let cancelled=false;const control=new AbortController();const fetch=fetcher([]);const p=new AiChatProvider(readAiConfig(env)!,authority,async(url,init)=>String(url).endsWith('/chat')?new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(frame(1,'start',{generation_id:'task'})+frame(2,'delta',{block_id:'t',text:'first'})));},cancel(){cancelled=true;}}),{headers:{'Content-Type':'text/event-stream'}}):fetch(url,init));
  const iter=p.generate(context,control.signal)[Symbol.asyncIterator]();expect((await iter.next()).value).toMatchObject({type:'delta'});control.abort();await new Promise(r=>setTimeout(r,0));expect(cancelled).toBe(true);await expect(iter.next()).rejects.toThrow();
 });
 it('does not POST when discovery fails and hides upstream credentials/errors',async()=>{
  let calls=0;const p=new AiChatProvider(readAiConfig(env)!,authority,async()=>{calls++;return new Response('secret upstream',{status:401});});await expect(async()=>{for await(const _ of p.generate(context,new AbortController().signal)){};}).rejects.toMatchObject({code:20001});expect(calls).toBe(1);
 });
 it('omits blank historical turns left by unsupported image-only messages',async()=>{
  const calls:{url:string;init?:RequestInit}[]=[];const p=new AiChatProvider(readAiConfig(env)!,authority,fetcher(calls));for await(const _ of p.generate({...context,history:[{role:'user',text:''},{role:'assistant',text:'  '},...context.history]},new AbortController().signal)){};
  expect(JSON.parse(calls[3].init!.body as string).history).toEqual(context.history);
 });
 it.each([1.2,null,{},'2.0'])('rejects invalid discovery protocol version %s before POST',async(version)=>{
  const base=fetcher([]);let posts=0;const p=new AiChatProvider(readAiConfig(env)!,authority,async(url,init)=>{if(String(url).endsWith('/chat'))posts++;const r=await base(url,init);if(String(url).endsWith('/version'))return Response.json({code:0,message:'success',request_id:'test',data:{protocol_version:version,service_version:'test'}});return r;});
  await expect(async()=>{for await(const _ of p.generate(context,new AbortController().signal)){};}).rejects.toThrow();expect(posts).toBe(0);
 });
 it('does not follow HTTP redirects or send credentials to their target',async()=>{
  let received=0;const target=createServer((_req,res)=>{received++;res.end();});await new Promise<void>(r=>target.listen(0,'127.0.0.1',r));const origin=createServer((_req,res)=>{res.writeHead(307,{Location:`http://127.0.0.1:${(target.address() as any).port}/stolen`});res.end();});await new Promise<void>(r=>origin.listen(0,'127.0.0.1',r));
  try{const p=new AiChatProvider(readAiConfig({...env,AI_SERVICE_URL:`http://127.0.0.1:${(origin.address() as any).port}`})!,authority);await expect(async()=>{for await(const _ of p.generate(context,new AbortController().signal)){};}).rejects.toMatchObject({code:20001});expect(received).toBe(0);}finally{origin.closeAllConnections();target.closeAllConnections();await Promise.all([new Promise(r=>origin.close(r)),new Promise(r=>target.close(r))]);}
 });
});
