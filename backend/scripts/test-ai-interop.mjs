import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {AiChatProvider}=require('../dist/ai/chat.js');
const {readAiConfig}=require('../dist/ai/config.js');
const {serviceToken,taskToken}=require('../dist/ai/auth.js');
const backend=fileURLToPath(new URL('..',import.meta.url)),ai=resolve(backend,'../ai');
const python=process.env.ANBAN_INTEROP_PYTHON||resolve(ai,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
const serviceSecret=randomBytes(48).toString('hex'),taskSecret=randomBytes(48).toString('hex');
const child=spawn(python,[resolve(backend,'test/fixtures/ai_service.py')],{cwd:ai,windowsHide:true,env:{
 ...process.env,PYTHONPATH:ai,PYTHONUTF8:'1',AI_SERVICE_SECRET:serviceSecret,AI_TASK_SECRET:taskSecret,
 AI_LLM_ENABLED:'false',AI_TOOLS_BASE_URL:'',AI_TOOLS_SERVICE_TOKEN:'',AI_TOOLS_SERVICE_SECRET:'',
 AI_TIMETABLE_MODEL:'',AI_TIMETABLE_IMAGE_HOSTS:'',AI_ISSUER:'anban-backend',AI_CALLER:'anban-backend',AI_AUDIENCE:'anban-ai',
},stdio:['ignore','pipe','pipe']});
let timeout;
try{
 const port=await new Promise((resolve,reject)=>{let output='';timeout=setTimeout(()=>reject(Error('Python fixture startup timeout')),20000);child.once('error',()=>reject(Error('Python fixture could not start; check ai/.venv or ANBAN_INTEROP_PYTHON')));child.once('exit',()=>reject(Error('Python fixture exited during startup')));child.stdout.on('data',chunk=>{output+=chunk;if(output.length>4096)return reject(Error('Unexpected fixture output'));const match=/INTEROP_PORT=(\d+)/.exec(output);if(match)resolve(Number(match[1]));});});clearTimeout(timeout);
 const url=`http://127.0.0.1:${port}`,config=readAiConfig({AI_SERVICE_ENABLED:'true',AI_SERVICE_URL:url,AI_ALLOW_LOOPBACK_HTTP:'true',AI_SERVICE_SECRET:serviceSecret,AI_TASK_SECRET:taskSecret});
 const authority={sub:'isolated-interop-user',task_id:'isolated-interop-task',grant_version:1,expires_at:Date.now()+60000};
 const provider=new AiChatProvider(config,async()=>authority);
 const context={task_id:authority.task_id,attempt:1,now:new Date().toISOString(),timezone:'Asia/Shanghai',history:[{role:'user',text:''}],input:{role:'user',text:'你好'},memories:[{id:'interop-memory',category:'preference',content:'喜欢简短回复',source:'manual',confirmed_at:new Date().toISOString(),status:'active',version:1}]};
 const events=[];for await(const e of provider.generate(context,AbortSignal.timeout(15000)))events.push(e);
 assert.deepEqual(events,[{type:'delta',block_id:'text_1',text:'你好，跨语言测试。'},{type:'block',block_id:'text_1',block_type:'text',data:{text:'你好，跨语言测试。'}},{type:'done'}]);
 const auth='Bearer '+await serviceToken(config),grant=await taskToken(config,authority);
 const request={context:{task_id:authority.task_id,now:context.now,timezone:context.timezone,tools:[]},history:[],input:context.input};
 async function post(body,headers){return fetch(url+'/internal/v1/chat',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error'});}
 assert.equal((await post(request,{})).status,401);
 assert.equal((await post(request,{Authorization:auth,'X-Task-Grant':'invalid'})).status,403);
 assert.equal((await post({...request,context:{...request.context,task_id:'other'}},{Authorization:auth,'X-Task-Grant':grant})).status,403);
 assert.equal((await post({...request,context:{...request.context,feedback:[]}},{Authorization:auth,'X-Task-Grant':grant})).status,400);
 console.log('API11 real FastAPI interoperability: discovery + dual JWT + memory schema + text SSE + authorization/schema rejection passed (explicit FakeLLM, no real model).');
}catch{console.error('AI interoperability failed; verify local Python environment and test fixture. No provider is called.');process.exitCode=1;}
finally{clearTimeout(timeout);if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}}
