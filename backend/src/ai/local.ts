import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {ToolsConfig} from '../tools/config';
import {AiClient} from './client';
import {AiConfig} from './config';

// Pass only the worker's settings. Database, App and OAuth credentials stay in Node.
export function localSettings(ai:AiConfig,port:number,tools?:ToolsConfig):NodeJS.ProcessEnv {
 const url=new URL(ai.url);
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!Number(url.port)||Number(url.port)===port)
  throw Error('Local AI requires a dedicated http://127.0.0.1 port');
 const env:NodeJS.ProcessEnv={};
 for(const name of ['PATH','SystemRoot','WINDIR','TEMP','TMP','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','LANG']){
  if(process.env[name])env[name]=process.env[name];
 }
 return {...env,PYTHONUTF8:'1',AI_SERVICE_SECRET:ai.serviceSecret,AI_TASK_SECRET:ai.taskSecret,
  AI_ISSUER:ai.issuer,AI_CALLER:ai.caller,AI_AUDIENCE:ai.audience,
  AI_TOOLS_BASE_URL:tools?'http://127.0.0.1:'+port:'',
  AI_TOOLS_ALLOW_LOOPBACK_HTTP:String(!!tools),AI_TOOLS_SERVICE_TOKEN:'',
  AI_TOOLS_SERVICE_SECRET:tools?.serviceSecret??'',AI_TOOLS_ISSUER:tools?.issuer,
  AI_TOOLS_CALLER:tools?.caller,AI_TOOLS_AUDIENCE:tools?.audience};
}

export async function startLocalAi(ai:AiConfig,port:number,tools?:ToolsConfig){
 const root=resolve(__dirname,'../../../ai');
 const python=resolve(root,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
 const child=spawn(python,['-m','anban_ai.local',new URL(ai.url).port],{
  cwd:root,env:localSettings(ai,port,tools),stdio:['pipe','pipe','inherit'],windowsHide:true,
 });
 let running=false;
 const stop=()=>{running=false;child.stdin.end();};
 const timeout=AbortSignal.timeout(45000);
 try{
  await new Promise<void>((ready,reject)=>{
   child.once('error',reject);
   child.once('exit',()=>{
    if(running){
     console.error('Local AI exited unexpectedly. Restart the backend.');
     process.exit(1);
    }
    reject(Error('Local AI exited during startup'));
   });
   timeout.addEventListener('abort',()=>reject(timeout.reason),{once:true});
   let output='';
   child.stdout.setEncoding('utf8').on('data',chunk=>{
    output+=chunk;
    if(output.includes('\n')){
     child.stdout.removeAllListeners('data');
     if(output.trim()==='bound')ready();
     else reject(Error('Invalid local AI startup response'));
    }
   });
  });
  const caps=await new AiClient(ai).discover(timeout);
  if(child.exitCode!==null||child.signalCode!==null||
    (tools&&(!caps.capabilities.tool_calling||!caps.block_types.includes('activity_card'))))
   throw Error('Required local AI capabilities unavailable');
  running=true;
  console.log('Local AI ready on '+ai.url+' (authenticated)');
  return stop;
 }catch(error){
  stop();
  child.kill();
  console.error('Local AI failed to start. Check ai/.venv, ai/.env, model config and loopback port.');
  throw error;
 }
}
