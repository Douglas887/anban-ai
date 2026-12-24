export type AiConfig={url:string;serviceSecret:string;taskSecret:string;issuer:string;caller:string;audience:string};
export function readAiConfig(env:Record<string,string|undefined>):AiConfig|undefined{
 const fail=(field:string):never=>{throw Error('Invalid '+field);};
 if(env.AI_SERVICE_ENABLED===undefined||env.AI_SERVICE_ENABLED==='false')return;
 if(env.AI_SERVICE_ENABLED!=='true')fail('AI_SERVICE_ENABLED');
 let url:URL;try{url=new URL(env.AI_SERVICE_URL??'');}catch{return fail('AI_SERVICE_URL');}
 if(url.pathname!=='/'||url.username||url.password||url.search||url.hash||!['http:','https:'].includes(url.protocol))fail('AI_SERVICE_URL');
 if(env.AI_ALLOW_LOOPBACK_HTTP!==undefined&&!['true','false'].includes(env.AI_ALLOW_LOOPBACK_HTTP))fail('AI_ALLOW_LOOPBACK_HTTP');
 if(url.protocol!=='https:'&&!(env.AI_ALLOW_LOOPBACK_HTTP==='true'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))fail('AI_SERVICE_URL');
 const serviceSecret=env.AI_SERVICE_SECRET??'',taskSecret=env.AI_TASK_SECRET??'';
 const reserved=[env.JWT_SECRET,env.HUAWEI_CLIENT_SECRET,env.HUAWEI_CREDENTIAL_KEY].filter(Boolean);
 if(Buffer.byteLength(serviceSecret.trim())<32||reserved.includes(serviceSecret))fail('AI_SERVICE_SECRET');
 if(Buffer.byteLength(taskSecret.trim())<32||taskSecret===serviceSecret||reserved.includes(taskSecret))fail('AI_TASK_SECRET');
 const identity=(field:string,fallback:string)=>{const value=env[field]??fallback;if(!value.trim())fail(field);return value;};
 return {url:url.toString().replace(/\/$/,''),serviceSecret,taskSecret,issuer:identity('AI_ISSUER','anban-backend'),caller:identity('AI_CALLER','anban-backend'),audience:identity('AI_AUDIENCE','anban-ai')};
}
