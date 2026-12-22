import {ApiError} from '../auth/store';
export const protocolError=():never=>{throw new ApiError(502,20003,'AI服务协议无效');};
export async function* parseSse(stream:ReadableStream<Uint8Array>,signal?:AbortSignal):AsyncGenerator<{id:number;event:string;data:unknown}>{
 const reader=stream.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let buffer='',lines:string[]=[],total=0,frameBytes=0,count=0;
 const cancel=()=>{void reader.cancel().catch(()=>{});};signal?.addEventListener('abort',cancel,{once:true});
 function line(value:string){frameBytes+=Buffer.byteLength(value)+1;if(frameBytes>262144)protocolError();if(value!==''){lines.push(value);return;}
  frameBytes=0;const fields=lines;lines=[];let id:string|undefined,event:string|undefined;const data:string[]=[];
  for(const line of fields){if(line.startsWith(':'))continue;const colon=line.indexOf(':'),key=colon<0?line:line.slice(0,colon);let value=colon<0?'':line.slice(colon+1);if(value.startsWith(' '))value=value.slice(1);if(key==='id'){if(id!==undefined)protocolError();id=value;}else if(key==='event'){if(event!==undefined)protocolError();event=value;}else if(key==='data')data.push(value);else protocolError();}
  if(!data.length){if(id!==undefined||event!==undefined)protocolError();return;}
  if(!id||!event||!/^\d+$/.test(id)||!Number.isSafeInteger(Number(id))||Number(id)<1||++count>2000)protocolError();
  try{return {id:Number(id),event:event!,data:JSON.parse(data.join('\n')) as unknown};}catch{return protocolError();}
 }
 try{
  while(true){signal?.throwIfAborted();const chunk=await reader.read();signal?.throwIfAborted();if(chunk.done){buffer+=decoder.decode();if(buffer||lines.length)protocolError();return;}
   total+=chunk.value.byteLength;if(total>2097152)protocolError();buffer+=decoder.decode(chunk.value,{stream:true});
   let match:RegExpExecArray|null;while((match=/\r\n|\r(?!$)|\n/.exec(buffer))){const text=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);const event=line(text);if(event)yield event;signal?.throwIfAborted();}if(Buffer.byteLength(buffer)+frameBytes>262144)protocolError();
  }
 }finally{signal?.removeEventListener('abort',cancel);await reader.cancel().catch(()=>{});reader.releaseLock();}
}
