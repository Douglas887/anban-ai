// Offline transport only. No task registration, database, device or external provider.
const {readFileSync} = require('node:fs');
const {randomBytes} = require('node:crypto');
const {AiChatProvider} = require('../dist/ai/chat');
const {readAiConfig} = require('../dist/ai/config');
const {applyEvent, emptyOutput} = require('../dist/chat/protocol');

const {PendingActivities} = require('../dist/activity/chat-cards');
async function replay({frames, context, text, templates}) {
  const config = readAiConfig({
    AI_SERVICE_ENABLED: 'true', AI_SERVICE_URL: 'http://127.0.0.1:1234',
    AI_ALLOW_LOOPBACK_HTTP: 'true', AI_SERVICE_SECRET: randomBytes(48).toString('hex'),
    AI_TASK_SECRET: randomBytes(48).toString('hex'),
  });
  const authorize = async () => ({
    sub: 'fixture', task_id: context.task_id, grant_version: 1,
    expires_at: Date.now() + 60000,
    scope: {tools: context.tools, metrics: [], memory_ids: [], allow_details: false},
  });
  const transport = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/chat')) {
      const body = frames.map(([event, data], i) =>
        'id: ' + (i + 1) + '\nevent: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'
      ).join('');
      return new Response(body, {headers: {'Content-Type': 'text/event-stream'}});
    }
    const data = path.endsWith('/health') ? {status: 'ready'} :
      path.endsWith('/version') ? {protocol_version: '1.0', service_version: 'test'} : {
        protocol_version: '1.0', capabilities: {text_chat: true, streaming: true, tool_calling: true},
        max_images: 0, max_context_tokens: 32768, block_types: ['text', 'activity_card'],
      };
    return Response.json({code: 0, message: 'success', request_id: 'test', data});
  };
  const provider = new AiChatProvider(config, authorize, transport);
  const output = emptyOutput(), pending = new PendingActivities();
  // Only the isolated SQL test proves persistence. Exercise the actual binder
  // here against the same independent catalog supplied to the Python tools.
  const records = new Map();
  const tx = {
    activity_templates: {findMany: async ({where}) => templates.filter(t =>
      t.title === where.title && t.category_id === where.category_id &&
      t.duration_minutes === where.duration_min
    ).map(t => ({...t, duration_min: t.duration_minutes, catalog_version: 1, constraints: {}}))},
    activity_recommendations: {create: async ({data}) => {
      records.set(data.id, data);
      return data;
    }},
  };
  const input = {...context, attempt: 1, history: [], input: {role: 'user', text}};
  for await (const event of provider.generate(input, new AbortController().signal)) {
    if (event.type.startsWith('tool_') || pending.collect(event, output)) continue;
    applyEvent(output, event);
    if (event.type === 'done') {
      await pending.commit(tx, 'fixture', 'answer', null, output, new Date());
    }
  }
  const cards = frames.filter(([event, b]) => event === 'block' && b.type === 'activity_card');
  const actionable = cards.filter(([, card]) => output.blocks.some(b =>
    b.type === 'activity_card' && b.block_id === card.block_id && records.has(b.recommendation_id)));
  return {cards: cards.length, actionable: actionable.length, blocks: output.blocks.map(b => b.type)};
}

replay(JSON.parse(readFileSync(0, 'utf8'))).then(result => console.log(JSON.stringify(result)));
