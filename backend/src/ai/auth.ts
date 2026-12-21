import {SignJWT} from 'jose';
import {AiConfig} from './config';
export type TaskAuthority={sub:string;task_id:string;grant_version:number;expires_at:number};
export type AuthorizeTask=(task:string,attempt:number)=>Promise<TaskAuthority>;
const bytes=(s:string)=>new TextEncoder().encode(s);
export async function serviceToken(c:AiConfig){return new SignJWT({}).setProtectedHeader({alg:'HS256'}).setIssuer(c.issuer).setAudience(c.audience).setSubject(c.caller).setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+120).sign(bytes(c.serviceSecret));}
export async function taskToken(c:AiConfig,a:TaskAuthority){
 const exp=Math.floor(Math.min(a.expires_at,Date.now()+120000)/1000);
 if(!a.sub||!a.task_id||!Number.isSafeInteger(a.grant_version)||a.grant_version<=0||exp<=Date.now()/1000)throw Error('Task authorization unavailable');
 return new SignJWT({task_id:a.task_id,grant_version:a.grant_version,tools:[],metrics:[],allow_details:false}).setProtectedHeader({alg:'HS256'}).setIssuer(c.issuer).setAudience(c.audience).setSubject(a.sub).setIssuedAt().setExpirationTime(exp).sign(bytes(c.taskSecret));
}
