import {addDays,localDay} from '../health/time';

export const activityRequest=/^(?:请)?把刚才推荐的活动安排在(今天|明天|后天)(?:上午|下午|晚上|早上|中午)?[零一二两三四五六七八九十\d]{1,3}点(?:半|[零一二三四五六七八九十\d]{1,3}分)?[。！!]?$/u;
export const nicknameRequest=/^(?:请问)?我的昵称是什么[？?。]?$/u;
export const calendarRequest=/^(?:请问)?(今天|明天|后天)(?:有什么|有哪些)(课|课程|个人日程|日程)[？?。]?$/u;

// Match direct requests only. Never derive access from history, AI output or quoted text.
export function chatScope(text:string,now:Date,timezone:string,catalog:boolean,previews=false,feedback=false){
 if(!catalog)return {tools:[] as string[]};
 const query=text.trim().replace(/[？?。！!]+$/u,'');
 if(/^(?:请)?(?:帮我)?(?:打开|查看|进入)(?:我的)?(?:课表|日程|健康记录|个人资料|记忆管理|兴趣探索)$/u.test(query))
  return {tools:[]};
 if(nicknameRequest.test(text.trim()))return {tools:['get_user_profile']};
 const calendar=calendarRequest.exec(text.trim());
 const activity=previews?activityRequest.exec(text.trim()):null;
 if(calendar||activity){
  const day=(calendar??activity)![1];
  const date=addDays(localDay(now,timezone),['今天','明天','后天'].indexOf(day));
  const name=activity?'preview_activity_schedule':calendar![2].startsWith('课')?'get_timetable':'get_personal_events';
  return {tools:[name],start_date:date,end_date:date,allow_details:true};
 }
 if(previews){
  const direct=/^(今天|明天|后天)(?:上午|下午|早上|晚上|中午)?[零一二两三四五六七八九十\d]{1,3}点(?:半|[零一二三四五六七八九十\d]{1,3}分)?安排[^，。？！；\n]{1,64}$/u.exec(query);
  if(direct){
   const date=addDays(localDay(now,timezone),['今天','明天','后天'].indexOf(direct[1]));
   return {tools:['preview_create_event'],start_date:date,end_date:date,allow_details:true};
  }
  const dateMatch=/^(?:请)?(帮我安排|删除|把)(今天|明天|后天)([^，。？！；\n]{1,80})$/u.exec(query);
  if(dateMatch){
   const [,verb,day,rest]=dateMatch;
   const date=addDays(localDay(now,timezone),['今天','明天','后天'].indexOf(day));
   const scope={start_date:date,end_date:date,allow_details:true};
   if(verb==='帮我安排')return {...scope,tools:['preview_create_event']};
   if(verb==='删除'||/改到|改为/u.test(rest)){
    return {...scope,tools:['get_personal_events',verb==='删除'?'preview_delete_event':'preview_update_event']};
   }
  }
  if(/^(?:请)?(?:帮我)?把(?:我的)?昵称改(?:为|成)[\p{L}\p{N}_-]{1,20}(?:[，,]简介改为[^。？！；\n]{1,80})?$/u.test(query))return {tools:['preview_profile_update']};
  if(/^(?:请)?记住我喜欢[^，。？！；\n]{1,80}$/u.test(query))return {tools:['preview_memory_update']};
  if(/^(?:请)?把免打扰时间改为[0-2]\d:[0-5]\d(?:到|至)[0-2]\d:[0-5]\d$/u.test(query))return {tools:['preview_care_settings']};
  if(/^(?:请)?把每日关怀上限改为[1-3]次$/u.test(query))return {tools:['preview_care_settings']};
 }
 if(/^(?:请问)?下节课前(?:能做什么|可以做什么|有什么活动)$/u.test(query))
  return {tools:['get_current_scene','get_activity_templates','get_user_preferences']};
 if(/^(?:请)?(?:查一下|查看|回顾)?(?:我的)?成长(?:统计|概览)$/u.test(query))
  return {tools:['get_growth_overview']};
 const review=/^(?:请)?回顾(?:我)?(今天|最近七天|最近7天)的(行动记录|活动记录|活动反馈)$/u.exec(query);
 if(review){
  const isFeedback=review[2]==='活动反馈';
  if(isFeedback&&!feedback)return {tools:[]};
  const end_date=localDay(now,timezone);
  return {tools:[isFeedback?'get_feedback_history':'get_activity_history'],allow_details:true,
   start_date:review[1]==='今天'?end_date:addDays(end_date,-6),end_date};
 }
 const tools:string[]=[];
 if(/^(?:请)?(?:根据|按|参考|结合)(?:我|我的)(?:兴趣|偏好)(?:给我)?推荐(?:一个|一些)?活动$/u.test(query)){
  tools.push('get_activity_templates','get_user_preferences');
 }else if(/^(?:请问)?(?:现在|当前)?(?:是否免打扰|免打扰开了吗|免打扰吗)$/u.test(query)){
  tools.push('get_current_scene');
 }else{
  const day=/^(?:请问|帮我查一下)?(今天|明天|后天)(?:有什么空档|有哪些空档|什么时候有空|有空吗|的空闲时间)$/u.exec(query);
  if(day){
   const date=addDays(localDay(now,timezone),['今天','明天','后天'].indexOf(day[1]));
   return {tools:['get_free_time'],start_date:date,end_date:date};
  }
  tools.push('get_activity_templates');
 }
 return {tools};
}
