import type {ActivityBlock} from '../activity/chat-cards';
import {z} from 'zod';
import {ApiError} from '../auth/store';
const blockId=z.string().min(1).max(80);
const event=z.discriminatedUnion('type',[
 z.object({type:z.literal('delta'),block_id:blockId,text:z.string().min(1).max(64000)}).strict(),
 z.object({type:z.literal('block'),block_id:blockId,block_type:z.string().min(1).max(40),data:z.unknown()}).passthrough(),
 z.object({type:z.literal('done')}).strict(),
]);
export const suggestedActions=z.object({
 actions:z.array(z.enum(['view_timetable','view_health','edit_profile','view_memory','explore','schedule'])).min(1).max(10)
}).strict();
export type CardBlock={block_id:string;type:'profile_card'|'memory_card'|'schedule_card';action_id:string;action_version:number;data:Record<string,unknown>};
export type Block=ActivityBlock|CardBlock|{block_id:string;type:'text'|'suggested_actions';data:{text:string}|{actions:string[]}};
export type Output={blocks:Block[];count:number;wireBytes:number};
export const emptyOutput=():Output=>({blocks:[],count:0,wireBytes:0});
const fail=():never=>{throw new ApiError(422,20003,'生成内容不符合协议或超出限制');};
export function applyEvent(state:Output,input:unknown,trusted?:CardBlock|ActivityBlock){
 const parsed=event.safeParse(input);if(!parsed.success)return fail();const e=parsed.data;
 if(state.count>=2000)return fail();
 if(e.type==='done'){state.count++;return {event:'done',payload:{}};}
 const old=state.blocks.find(b=>b.block_id===e.block_id);let block:Block;
 if(old&&'action_id' in old&&(!trusted||!('action_id' in trusted)||trusted.action_id!==old.action_id))return fail();
 if(e.type==='delta'){
  if(old&&old.type!=='text')return fail();
  block={block_id:e.block_id,type:'text',data:{text:((old?.data as {text?:string})?.text??'')+e.text}};
 }else{
  const t=z.object({text:z.string().max(64000)}).strict().safeParse(e.data),s=suggestedActions.safeParse(e.data);
  block=trusted??(e.block_type==='text'&&t.success?{block_id:e.block_id,type:'text',data:t.data}:e.block_type==='suggested_actions'&&s.success?{block_id:e.block_id,type:'suggested_actions',data:s.data}:{block_id:e.block_id,type:'text',data:{text:'这部分内容暂不能验证，请通过对应功能查看或操作。'}});
 }
 const blocks=state.blocks.filter(b=>b.block_id!==block.block_id),index=state.blocks.findIndex(b=>b.block_id===block.block_id);
 if(index<0)blocks.push(block);else blocks.splice(index,0,block);
 if(blocks.length>64||blocks.reduce((n,b)=>n+(b.type==='text'?(b.data as {text:string}).text.length:0),0)>64000)return fail();
 const result=e.type==='delta'?{event:'delta',payload:{block_id:e.block_id,text:e.text}}:{event:'block',payload:block},wireBytes=Buffer.byteLength(JSON.stringify(result),'utf8');
 if(state.wireBytes+wireBytes>1048576)return fail();
 state.blocks=blocks;state.count++;state.wireBytes+=wireBytes;
 return result;
}
export const outputText=(blocks:Block[])=>blocks.filter(b=>b.type==='text').map(b=>(b.data as {text:string}).text).join('\n');
