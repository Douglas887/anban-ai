import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {once} from 'node:events';
import {AiChatProvider} from '../../src/ai/chat';
import {readAiConfig} from '../../src/ai/config';
import {serviceToken,AuthorizeTask} from '../../src/ai/auth';
import {ToolsConfig} from '../../src/tools/config';

export async function startBreakAi(port:string,tools:ToolsConfig,authorize:AuthorizeTask){
 const ai=resolve('../ai');
 const config=readAiConfig({
  AI_SERVICE_ENABLED:'true',AI_SERVICE_URL:'http://127.0.0.1:1',AI_ALLOW_LOOPBACK_HTTP:'true',
  AI_TASK_SECRET:tools.taskSecret,AI_SERVICE_SECRET:process.env.JWT_SECRET!+'-test-outbound',
 })!;
 const token=await serviceToken({...config,serviceSecret:tools.serviceSecret,
  caller:tools.caller,issuer:tools.issuer,audience:tools.audience});
 const child=spawn(process.env.ANBAN_INTEROP_PYTHON||resolve(ai,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python'),
  [resolve('test/fixtures/ai_service.py')],{cwd:ai,windowsHide:true,env:{
   ...process.env,PYTHONPATH:ai,PYTHONUTF8:'1',AI_LLM_ENABLED:'false',
   AI_TASK_SECRET:config.taskSecret,AI_SERVICE_SECRET:config.serviceSecret,
   AI_ISSUER:config.issuer,AI_CALLER:config.caller,AI_AUDIENCE:config.audience,
   AI_TOOLS_BASE_URL:'https://backend.test',AI_TOOLS_SERVICE_TOKEN:token,AI_TOOLS_SERVICE_SECRET:'',
   ANBAN_TEST_TOOL_PORT:port,AI_TIMETABLE_MODEL:'',AI_TIMETABLE_IMAGE_HOSTS:'',
  },stdio:['ignore','pipe','inherit']});
 const close=async()=>{
  if(child.pid&&child.exitCode===null&&child.signalCode===null){
   const exited=once(child,'exit');child.kill();await exited;
  }
 };
 let timer:NodeJS.Timeout|undefined;
 try{
  const aiPort=await new Promise<string>((ok,fail)=>{
   timer=setTimeout(()=>fail(Error('FastAPI startup timeout')),12000);
   child.once('error',fail);child.once('exit',()=>fail(Error('FastAPI exited')));
   let out='';
   child.stdout.on('data',chunk=>{
    out+=chunk;
    const match=/INTEROP_PORT=(\d+)\s/.exec(out);
    if(match)ok(match[1]);
   });
  });
  return {provider:new AiChatProvider({...config,url:'http://127.0.0.1:'+aiPort},authorize),close};
 }catch(e){await close();throw e;}finally{clearTimeout(timer);}
}
