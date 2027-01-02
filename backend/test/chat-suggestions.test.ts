import {expect,it,vi} from 'vitest';
import {GenerationRunner} from '../src/chat/generation';
import {proposalSchema} from '../src/memory/schemas';
import {ChatService} from '../src/chat/service';

it('uses one stable candidate key per statement and checks cancellation after conflicts',async()=>{
 const proposeForMessage=vi.fn(),abort=new AbortController();
 const task={state:'completed',result:{id:'answer',is_selected:true,version:1},input:{body:'我喜欢摄影'},memory_version:1};
 const tx={message_attachments:{count:()=>0},message_actions:{count:()=>0},user_settings:{findUnique:()=>null}};
 const chat=Object.assign(Object.create(ChatService.prototype),{
  rawTask:()=>task,verifyTask:vi.fn(),access:{user:(_:string,fn:Function)=>fn(tx)},
  memory:{snapshot:()=>({version:1,memories:[]}),proposeForMessage},
  memoryJobs:{extract:()=>[{category:'interest',content:'喜欢摄影'}],conflicts:vi.fn(()=>[])},
 });
 const run=()=>chat.suggestMemories('user','task',abort.signal);
 expect(await run()).toBe('pending');
 await run();
 expect(proposalSchema.safeParse(proposeForMessage.mock.calls[0][2]).success).toBe(true);
 expect(proposeForMessage.mock.calls[0][2].proposal_key).toBe(proposeForMessage.mock.calls[1][2].proposal_key);
 chat.memoryJobs.conflicts.mockImplementation(()=>{abort.abort();return [];});
 await expect(run()).rejects.toThrow();
 expect(proposeForMessage).toHaveBeenCalledTimes(2);
});

it('a delayed heartbeat leaves the completed attempt alone but stops stale workers',async()=>{
 const task={state:'completed',attempt:2};
 const chat={access:{user:(_:string,fn:Function)=>fn({})},rawTask:()=>task,verifyTask:vi.fn()};
 const runner=Object.assign(Object.create(GenerationRunner.prototype),{chat});
 const controller=new AbortController();
 await runner.checkLease('user','task',2,controller);
 expect(controller.signal.aborted).toBe(false);
 expect(chat.verifyTask).not.toHaveBeenCalled();
 await runner.checkLease('user','task',1,controller);
 expect(controller.signal.aborted).toBe(true);
});
