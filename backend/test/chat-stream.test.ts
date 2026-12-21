import {it,expect,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {ChatController} from '../src/chat/controller';
import {ApiError} from '../src/auth/store';
it('stops writing after backpressure until drain or connection close',async()=>{
 const response=new EventEmitter() as any,writes:string[]=[];
 response.status=()=>response;response.setHeader=()=>response;response.getHeader=()=> 'request';response.flushHeaders=()=>{};response.end=()=>{};
 response.write=(value:string)=>{writes.push(value);setTimeout(()=>response.emit('close'),10);return false;};
 const service={streamBatch:async()=>({terminal:true,last_event_id:200,events:Array.from({length:200},(_,i)=>({id:i+1,event:'delta',data:{text:'hello'}}))})};
 await new ChatController(service as any).stream('Bearer test',undefined,'generation',response);
 expect(writes).toHaveLength(1);
});
it('checks the stream deadline again after a blocked write drains',async()=>{
 let now=0;const time=vi.spyOn(Date,'now').mockImplementation(()=>now),response=new EventEmitter() as any,writes:string[]=[];
 response.status=()=>response;response.setHeader=()=>response;response.flushHeaders=()=>{};response.end=()=>{};
 response.write=(value:string)=>{writes.push(value);if(writes.length===1){setTimeout(()=>{now=180001;response.emit('drain');},10);return false;}return true;};
 const service={streamBatch:async()=>({terminal:true,last_event_id:2,events:[{id:1,event:'delta',data:{text:'first'}},{id:2,event:'delta',data:{text:'after-deadline'}}]})};
 try{await new ChatController(service as any).stream('Bearer test',undefined,'generation',response);expect(writes).toHaveLength(1);}finally{time.mockRestore();}
});
it('revalidates visibility after drain before sending another private event',async()=>{
 const response=new EventEmitter() as any,writes:string[]=[];let revoked=false;
 response.status=()=>response;response.setHeader=()=>response;response.getHeader=()=> 'request';response.flushHeaders=()=>{};response.end=()=>{};
 response.write=(value:string)=>{writes.push(value);if(writes.length===1){setTimeout(()=>{revoked=true;response.emit('drain');},10);return false;}return true;};
 const service={streamBatch:async()=>{if(revoked)throw new ApiError(401,10002,'revoked');return {terminal:true,last_event_id:2,events:[{id:1,event:'delta',data:{text:'first'}},{id:2,event:'delta',data:{text:'private-after-revocation'}}]};}};
 await new ChatController(service as any).stream('Bearer test',undefined,'generation',response);expect(writes.join('')).not.toContain('private-after-revocation');expect(writes.join('')).toContain('event: error');
});
