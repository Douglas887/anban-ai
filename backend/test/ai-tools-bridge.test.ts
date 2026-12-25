import {expect, it} from 'vitest';
import {jwtVerify} from 'jose';
import {AiChatProvider} from '../src/ai/chat';
import {readAiConfig} from '../src/ai/config';
import {TaskScope} from '../src/tools/auth';

const config = readAiConfig({
  AI_SERVICE_ENABLED: 'true', AI_SERVICE_URL: 'http://127.0.0.1:1234',
  AI_ALLOW_LOOPBACK_HTTP: 'true', AI_SERVICE_SECRET: 'service-'.repeat(8),
  AI_TASK_SECRET: 'task-'.repeat(8),
})!;
const context = {
  task_id: 'task', attempt: 1, now: new Date().toISOString(), timezone: 'Asia/Shanghai',
  history: [], input: {role: 'user' as const, text: '你好'},
};
const scope: TaskScope = {
  tools: ['get_user_profile'], metrics: [], memory_ids: [], allow_details: false,
  start_date: '2026-12-01', end_date: '2026-12-31',
};
type Frame = [string, unknown];
const text: Frame = ['block', {block_id: 't', type: 'text', data: {text: '你好'}}];
const start: Frame = ['start', {generation_id: 'task'}];
const done: Frame = ['done', {generation_id: 'task'}];
function fixture(frames: Frame[], options: {summary?: boolean; vision?: boolean; scope?: TaskScope; calling?: boolean; blocks?: string[]} = {}) {
  let post: RequestInit | undefined;
  const provider = new AiChatProvider(config, async () => ({
    sub: 'internal-user', task_id: 'task', grant_version: 1,
    expires_at: Date.now() + 60000, ...(options.scope ? {scope: options.scope} : {}),
  }), async (url, init) => {
    const path = String(url);
    if(path.endsWith('/chat/summary')){
      const body=JSON.parse(String(init?.body));
      expect(body).toMatchObject({context:{tools:[]},from_seq:1,to_seq:2,turns:[{role:'user',text:'first'},{role:'assistant',text:'second'}]});
      return Response.json({code:0,message:'ok',request_id:'r',data:{summary:'old turns'}});
    }
    if (path.endsWith('/chat')) {
      post = init;
      return new Response(frames.map(([event, data], i) =>
        `id: ${i + 1}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
      {headers: {'Content-Type': 'text/event-stream'}});
    }
    return Response.json({code: 0, message: 'success', request_id: 'test', data:
      path.endsWith('/health') ? {status: 'ready'} : path.endsWith('/version') ?
        {protocol_version: '1.0', service_version: 'test'} : {
          protocol_version: '1.0', capabilities: {text_chat: true, streaming: true, image_understanding: options.vision ?? false, tool_calling: options.calling ?? true},
          max_images: options.vision ? 1 : 0, max_context_tokens: 32768, block_types: options.blocks ?? ['text'],
        }});
  },options.summary);
  async function collect(value = context) {
    const result: unknown[] = [];
    for await (const event of provider.generate(value, new AbortController().signal)) result.push(event);
    return result;
  }
  return {collect, request: () => post!};
}

it('signs exactly the persistent task scope and negotiates context without caller-selected permissions', async () => {
  const f = fixture([start, text, done], {scope});
  await f.collect({...context, tools: ['get_health_trends']} as typeof context);
  const body = JSON.parse(f.request().body as string);
  expect(body.context.tools).toEqual(['get_user_profile']);
  const token = new Headers(f.request().headers).get('X-Task-Grant')!;
  const {payload} = await jwtVerify(token, new TextEncoder().encode(config.taskSecret));
  expect(payload).toMatchObject({...scope, sub: 'internal-user', task_id: 'task', grant_version: 1});
  expect(JSON.stringify(body)).not.toContain(token);
  expect(JSON.stringify(body)).not.toContain('internal-user');
});

it('keeps tools empty without a persistent grant despite caller context fields', async () => {
  const f = fixture([start, text, done]);
  await f.collect({...context, tools: ['get_user_profile']} as typeof context);
  expect(JSON.parse(f.request().body as string).context.tools).toEqual([]);
});

it('uses the capability intersection without mutating the persisted token scope', async () => {
  const f = fixture([start, text, done], {scope, calling: false});
  await f.collect();
  expect(JSON.parse(f.request().body as string).context.tools).toEqual([]);
  const {payload} = await jwtVerify(new Headers(f.request().headers).get('X-Task-Grant')!, new TextEncoder().encode(config.taskSecret));
  expect(payload.tools).toEqual(scope.tools);
});

it('maps paired, allowed tool progress without arguments or credentials', async () => {
  const f = fixture([start,
    ['tool_start', {call_id: 'call', tool_name: 'get_user_profile'}],
    ['tool_end', {call_id: 'call', tool_name: 'get_user_profile', ok: true}], text, done], {scope});
  expect(await f.collect()).toEqual([
    {type: 'tool_start', call_id: 'call', tool_name: 'get_user_profile'},
    {type: 'tool_end', call_id: 'call', tool_name: 'get_user_profile', ok: true},
    {type: 'block', block_id: 't', block_type: 'text', data: {text: '你好'}}, {type: 'done'},
  ]);
});

it.each<Frame[]>([
  [['tool_start', {call_id: 'c', tool_name: 'get_health_overview'}]],
  [['tool_end', {call_id: 'c', tool_name: 'get_user_profile', ok: true}]],
  [['tool_start', {call_id: 'c', tool_name: 'get_user_profile'}], ['tool_start', {call_id: 'c', tool_name: 'get_user_profile'}]],
  [['tool_start', {call_id: 'c', tool_name: 'get_user_profile', arguments: {token: 'hidden'}}]],
  [['tool_start', {call_id: 'c', tool_name: 'get_user_profile'}], ['tool_end', {call_id: 'other', tool_name: 'get_user_profile', ok: false}]],
  [['tool_start', {call_id: 'c', tool_name: 'get_user_profile'}], ['tool_end', {call_id: 'c', tool_name: 'get_user_profile', ok: false}], ['tool_end', {call_id: 'c', tool_name: 'get_user_profile', ok: false}]],
  [['tool_start', {call_id: 'c', tool_name: 'get_user_profile'}]],
])('rejects unauthorized, unmatched, repeated or unfinished progress (%j)', async (...events) => {
  await expect(fixture([start, ...events, text, done], {scope}).collect()).rejects.toMatchObject({code: 20003});
});

it('caps unique progress calls independently of the SSE event limit', async () => {
  const progress: Frame[] = Array.from({length: 101}, (_, i): Frame[] => [
    ['tool_start', {call_id: 'c' + i, tool_name: 'get_user_profile'}],
    ['tool_end', {call_id: 'c' + i, tool_name: 'get_user_profile', ok: true}],
  ]).flat();
  await expect(fixture([start, ...progress.slice(0, 200), text, done], {scope}).collect()).resolves.toHaveLength(202);
  await expect(fixture([start, ...progress, text, done], {scope}).collect()).rejects.toMatchObject({code: 20003});
});

it('forwards only preview references for advertised allowed cards, leaving fields and actions to SQL validation', async () => {
  const f = fixture([start, ['block', {block_id: 'p', type: 'profile_card', data: {
    operation: 'preview_profile_update', preview_id: 'a0c8a7d0-bc20-4b81-9f9a-45e0a654bcdc', fields: {nickname: 'model override'},
  }}], done], {scope: {...scope, tools: ['preview_profile_update']}, blocks: ['text', 'profile_card']});
  expect(await f.collect()).toEqual([
    {type: 'block', block_id: 'p', block_type: 'profile_card', data: {
      operation: 'preview_profile_update', preview_id: 'a0c8a7d0-bc20-4b81-9f9a-45e0a654bcdc', fields: {},
    }}, {type: 'done'},
  ]);
});

it('rejects unadvertised or unauthorized preview cards', async () => {
  const card: Frame = ['block', {block_id: 'p', type: 'profile_card', data: {
    operation: 'preview_profile_update', preview_id: 'a0c8a7d0-bc20-4b81-9f9a-45e0a654bcdc', fields: {},
  }}];
  for (const options of [{scope: {...scope, tools: ['preview_profile_update']}}, {scope, blocks: ['text', 'profile_card']}]) {
    await expect(fixture([start, card, done], options).collect()).rejects.toMatchObject({code: 20003});
  }
});

it('rejects mismatched preview types and model-supplied action credentials', async () => {
  const data = {operation: 'preview_profile_update', preview_id: 'preview-reference', fields: {}};
  const options = {scope: {...scope, tools: ['preview_profile_update']}, blocks: ['text', 'memory_card', 'profile_card']};
  for (const value of [
    {block_id: 'p', type: 'memory_card', data},
    {block_id: 'p', type: 'profile_card', data, action_id: 'forged', action_version: 1},
  ]) await expect(fixture([start, ['block', value], done], options).collect()).rejects.toMatchObject({code: 20003});
});

it('requires a successful authorized template lookup before forwarding a candidate',async()=>{
  const data={title:'观察光影',instructions:'观察身边的光影',rationale:'课间',category_id:'photography',duration_minutes:5,direction:'discovery'};
  const block:Frame=['block',{block_id:'photo',type:'activity_card',data}];
  const tool={tool_name:'get_activity_templates',call_id:'catalog'};
  const options={scope:{...scope,tools:[tool.tool_name]},blocks:['text','activity_card']};
  for(const ok of [false,true]){
    const frames:Frame[]=[start,['tool_start',tool],['tool_end',{...tool,ok}],block,done];
    const events=await fixture(frames,options).collect();
    expect(events[2]).toMatchObject({block_type:'activity_card'});
    expect((events[2] as any).data).toEqual(ok?data:{});
  }
  const events=await fixture([start,block,done],options).collect();
  expect((events[0] as any).data).toEqual({});
});

it('strips unsupported advertised card data before the backend safe fallback', async () => {
  const f = fixture([start, ['block', {block_id: 'a', type: 'activity_card', data: {recommendation_id: 'forged'}}], done], {
    scope, blocks: ['text', 'activity_card'],
  });
  expect(await f.collect()).toEqual([{type: 'block', block_id: 'a', block_type: 'activity_card', data: {}}, {type: 'done'}]);
});

it('sends current signed images only with negotiated vision and a valid lifetime', async () => {
 const image={url:'https://files.test/api/v1/files/1/content?token=test',expires_at:new Date(Date.now()+300000).toISOString()};
 const input={...context,images:[image]};
 const f=fixture([start,text,done],{vision:true});
 await f.collect(input);
 expect(JSON.parse(String(f.request().body)).input.images).toEqual([image]);
 for(const images of [[image,image],[{...image,expires_at:new Date(0).toISOString()}],[{...image,url:'http://files.test/a'}]]){
  const bad=fixture([start,text,done],{vision:true});
  await expect(bad.collect({...input,images})).rejects.toMatchObject({code:20001});
  expect(bad.request()).toBeUndefined();
 }
 await expect(fixture([start,text,done]).collect(input)).rejects.toMatchObject({code:20001});
});

it('summarizes only authorized older turns, retains recent history and does not reuse the summary',async()=>{
 const f=fixture([start,text,done],{summary:true});
 const prior=[{seq:1,role:'user',text:'first'},{seq:2,role:'assistant',text:'second'}];
 await f.collect({...context,prior} as typeof context);
 expect(JSON.parse(String(f.request().body))).toMatchObject({history:[],summary:'old turns'});
 await f.collect(context);
 expect(JSON.parse(String(f.request().body))).not.toHaveProperty('summary');
});
