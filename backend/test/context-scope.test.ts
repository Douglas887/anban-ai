import {it,expect} from 'vitest';
import {chatScope} from '../src/tools/chat-scope';

const at=new Date('2026-12-31T16:10:00Z');
const scope=(text:string)=>chatScope(text,at,'Asia/Shanghai',true);
it('requests only the explicit read and a bounded local date',()=>{
 expect(scope('今天有什么空档？')).toEqual({tools:['get_free_time'],start_date:'2027-01-01',end_date:'2027-01-01'});
 expect(scope('明天什么时候有空')).toMatchObject({start_date:'2027-01-02',end_date:'2027-01-02'});
 expect(scope('现在是否免打扰')).toEqual({tools:['get_current_scene']});
 expect(scope('请根据我的兴趣推荐活动').tools).toEqual(['get_activity_templates','get_user_preferences']);
});
it('does not infer personal grants from unrelated chat, refusal or ambiguous dates',()=>{
 for(const text of ['你好','不要查我的空档','今天和明天的空档','不要根据我的兴趣推荐活动','查我的心率','我想拍照'])
  expect(scope(text).tools.filter(k=>k!=='get_activity_templates')).toEqual([]);
 expect(chatScope('今天有什么空档？',at,'Asia/Shanghai',false).tools).toEqual([]);
});

it('limits schedule previews to one explicit day and the operation requested',()=>{
 const preview=(text:string)=>chatScope(text,at,'Asia/Shanghai',true,true);
 expect(preview('明天下午三点安排十分钟摄影')).toEqual({
  start_date:'2027-01-02',end_date:'2027-01-02',allow_details:true,tools:['preview_create_event']
 });
 expect(preview('删除明天的组会').tools).toEqual(['get_personal_events','preview_delete_event']);
 expect(preview('下节课前能做什么？').tools).toEqual(['get_current_scene','get_activity_templates','get_user_preferences']);
 for(const t of ['不要删除明天的组会','明天不要安排十分钟摄影','她说：请记住我喜欢摄影','删除明天的组会，顺便查看昨天的日程']){
  expect(preview(t).tools).toEqual(['get_activity_templates']);
 }
 expect(scope('明天下午三点安排十分钟摄影').tools).toEqual(['get_activity_templates']);
});

it('grants only a nickname preview for direct colloquial requests',()=>{
 const tools=(text:string)=>chatScope(text,at,'Asia/Shanghai',true,true).tools;
 for(const text of ['帮我把昵称改成小云朵','请把我的昵称改为测试同学','请帮我把我的昵称改成小云朵。'])
  expect(tools(text)).toEqual(['preview_profile_update']);
 for(const text of ['不要把昵称改成小云朵','他说帮我把昵称改成小云朵','把昵称改成小云朵，删除日程'])
  expect(tools(text)).not.toContain('preview_profile_update');
});
