import {describe,it,expect} from 'vitest';
import {applyEvent,emptyOutput} from '../src/chat/protocol';
import {postSchema} from '../src/chat/schemas';
describe('API06 generation protocol',()=>{
 it('appends deltas to a stable block and replaces the provisional block on final text',()=>{
  const s=emptyOutput();applyEvent(s,{type:'delta',block_id:'one',text:'今天'});applyEvent(s,{type:'delta',block_id:'one',text:'休息'});
  expect(s.blocks).toEqual([{block_id:'one',type:'text',data:{text:'今天休息'}}]);
  applyEvent(s,{type:'block',block_id:'one',data:{text:'今天休息一下'},block_type:'text'});
  expect(s.blocks).toEqual([{block_id:'one',type:'text',data:{text:'今天休息一下'}}]);
 });
 it('does not grant business action IDs asserted by a model',()=>{
  const s=emptyOutput(),r=applyEvent(s,{type:'block',block_id:'forged',block_type:'schedule_card',action_id:'victim',data:{operation:'delete_all',preview_id:'forged',fields:{}}});
  expect(r.event).toBe('block');expect(s.blocks[0].type).toBe('text');expect(JSON.stringify(s.blocks)).not.toContain('victim');
 });
 it('rejects empty input, unknown fields and excessive attachments',()=>{
  expect(postSchema.safeParse({mode:'queue'}).success).toBe(false);expect(postSchema.safeParse({mode:'queue',text:'hello',role:'admin'}).success).toBe(false);
  expect(postSchema.safeParse({mode:'queue',file_ids:Array(11).fill('file')}).success).toBe(false);
 });
 it('rejects invalid events and oversized answers without partially mutating output',()=>{
  const s=emptyOutput();expect(()=>applyEvent(s,{type:'delta',block_id:'x',text:'a'.repeat(64001)})).toThrow();expect(s.blocks).toEqual([]);
  expect(()=>applyEvent(s,{type:'execute',sql:'DELETE'})).toThrow();
 });
 it('allows only backend registered suggested action identifiers',()=>{
  const s=emptyOutput();applyEvent(s,{type:'block',block_id:'options',block_type:'suggested_actions',data:{actions:['view_timetable']}});expect(s.blocks[0].type).toBe('suggested_actions');
  applyEvent(s,{type:'block',block_id:'bad',block_type:'suggested_actions',data:{actions:['run_sql']}});expect(s.blocks[1].type).toBe('text');
 });
 it('bounds total replay bytes even when a provider repeatedly replaces the same block',()=>{
  const s=emptyOutput();expect(()=>{for(let i=0;i<30;i++)applyEvent(s,{type:'block',block_id:'same',block_type:'text',data:{text:'a'.repeat(64000)}});}).toThrow();
 });
});
