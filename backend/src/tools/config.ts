export type ToolsConfig={serviceSecret:string;taskSecret:string;issuer:string;caller:string;audience:string;taskIssuer:string;taskAudience:string};
export function readToolsConfig(env:Record<string,string|undefined>):ToolsConfig|undefined{
 if(env.AI_TOOLS_ENABLED===undefined||env.AI_TOOLS_ENABLED==='false')return;
 if(env.AI_TOOLS_ENABLED!=='true')throw Error('Invalid AI_TOOLS_ENABLED');
 const serviceSecret=env.AI_TOOLS_SERVICE_SECRET??'',taskSecret=env.AI_TASK_SECRET??'';
 const forbidden=[env.JWT_SECRET,env.AI_SERVICE_SECRET,env.HUAWEI_CLIENT_SECRET,env.HUAWEI_CREDENTIAL_KEY].filter(Boolean);
 if(Buffer.byteLength(serviceSecret.trim())<32||forbidden.includes(serviceSecret))throw Error('Invalid AI_TOOLS_SERVICE_SECRET');
 if(Buffer.byteLength(taskSecret.trim())<32||taskSecret===serviceSecret||forbidden.includes(taskSecret))throw Error('Invalid AI_TASK_SECRET');
 const identity=(k:string,d:string)=>{const v=env[k]??d;if(!v.trim())throw Error('Invalid '+k);return v;};
 return {serviceSecret,taskSecret,issuer:identity('AI_TOOLS_ISSUER','anban-ai'),caller:identity('AI_TOOLS_CALLER','anban-ai'),audience:identity('AI_TOOLS_AUDIENCE','anban-backend'),taskIssuer:identity('AI_ISSUER','anban-backend'),taskAudience:identity('AI_AUDIENCE','anban-ai')};
}
