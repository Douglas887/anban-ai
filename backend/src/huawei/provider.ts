import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {z} from 'zod';
import {ApiError} from '../auth/store';
export type HuaweiConfig={enabled:boolean;clientId:string;clientSecret:string;redirectUri:string;scopes:string[];encryptionKey:string;keyRef:string};
export function huaweiConfig(env:NodeJS.ProcessEnv):HuaweiConfig{
 if(env.HUAWEI_ENABLED!=='true')return {enabled:false,clientId:'',clientSecret:'',redirectUri:'',scopes:[],encryptionKey:'',keyRef:''};
 const required=['HUAWEI_CLIENT_ID','HUAWEI_CLIENT_SECRET','HUAWEI_REDIRECT_URI','HUAWEI_SCOPES','HUAWEI_CREDENTIAL_KEY'];
 if(required.some(k=>!env[k]))throw Error('Huawei configuration incomplete');
 const uri=new URL(env.HUAWEI_REDIRECT_URI!);
 const scopes=env.HUAWEI_SCOPES!.trim().split(/\s+/);
 if(uri.protocol!=='https:'||uri.username||uri.password||uri.hash||uri.pathname!=='/api/v1/huawei/callback'||scopes.some(s=>s!=='openid'&&!/^https:\/\/www\.huawei\.com\/healthkit\/(?:[a-z.]+\.read|historydata\.open\.[a-z]+)$/.test(s)))throw Error('Huawei callback or scopes invalid');
 const config={enabled:true,clientId:env.HUAWEI_CLIENT_ID!,clientSecret:env.HUAWEI_CLIENT_SECRET!,redirectUri:uri.toString(),scopes,encryptionKey:env.HUAWEI_CREDENTIAL_KEY!,keyRef:env.HUAWEI_KEY_REF??'v1'};
 new CredentialVault(config.encryptionKey,config.keyRef);return config;
}
export class CredentialVault{
 private key:Buffer;
 constructor(encoded:string,readonly keyRef:string){
  this.key=Buffer.from(encoded,'base64');
  if(this.key.length!==32||!keyRef||keyRef.length>128||!(/^[A-Za-z0-9+/]{43}=$/.test(encoded)))throw Error('Invalid Huawei credential encryption key');
 }
 seal(value:string,context:string){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),encrypted].map(b=>b.toString('base64url')).join('.');
 }
 open(value:string,context:string,keyRef:string){
  if(keyRef!==this.keyRef)throw new ApiError(503,12003,'授权凭证密钥版本不可用');
  const parts=value.split('.');if(parts.length!==3)throw Error('Invalid sealed credential');
  const [iv,tag,ciphertext]=parts.map(p=>Buffer.from(p,'base64url'));
  const cipher=createDecipheriv('aes-256-gcm',this.key,iv);cipher.setAAD(Buffer.from(context));cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(ciphertext),cipher.final()]).toString('utf8');
 }
}
export type OAuthTokens={access:string;refresh?:string;expiresAt:Date;scopes:string[]};
export class HuaweiGrantExpired extends ApiError{
 constructor(){super(403,12001,'华为授权已失效，请重新授权');}
}
export interface OAuthProvider{
 readonly config:HuaweiConfig;
 authorizeUrl(state:string):string;
 exchange(code:string):Promise<OAuthTokens>;
 refresh(token:string):Promise<OAuthTokens>;
}
export class HuaweiOAuth implements OAuthProvider{
 constructor(readonly config:HuaweiConfig,private transport:typeof fetch=fetch){}
 authorizeUrl(state:string){
  if(!this.config.enabled)throw new ApiError(503,12003,'华为接入尚未配置或开放');
  const url=new URL('https://oauth-login.cloud.huawei.com/oauth2/v3/authorize');
  for(const [k,v] of Object.entries({response_type:'code',client_id:this.config.clientId,redirect_uri:this.config.redirectUri,scope:this.config.scopes.join(' '),state,access_type:'offline',display:'touch'}))url.searchParams.set(k,v);
  return url.toString();
 }
 exchange(code:string){return this.token({grant_type:'authorization_code',code,redirect_uri:this.config.redirectUri});}
 refresh(refresh_token:string){return this.token({grant_type:'refresh_token',refresh_token});}
 private async token(input:Record<string,string>):Promise<OAuthTokens>{
  if(!this.config.enabled)throw new ApiError(503,12003,'华为接入尚未配置或开放');
  let response:Response;
  try{response=await this.transport('https://oauth-login.cloud.huawei.com/oauth2/v3/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...input,client_id:this.config.clientId,client_secret:this.config.clientSecret}),redirect:'error',signal:AbortSignal.timeout(5000)});}
  catch{throw new ApiError(503,12002,'华为授权服务暂不可用');}
  let body:unknown;try{body=await response.json();}catch{throw new ApiError(503,12002,'华为授权响应无法验证');}
  if(!response.ok){const error=z.object({error:z.string()}).safeParse(body);if(error.success&&['invalid_grant','invalid_token'].includes(error.data.error))throw new HuaweiGrantExpired();throw new ApiError(503,12002,'华为授权服务暂不可用');}
  const parsed=z.object({access_token:z.string().min(1),refresh_token:z.string().min(1).optional(),expires_in:z.number().positive().max(31536000),scope:z.string(),token_type:z.string().transform(s=>s.trim().toLowerCase()).refine(s=>s==='bearer')}).safeParse(body);
  if(!parsed.success)throw new ApiError(503,12002,'华为授权响应无法验证');
  const data=parsed.data,scopes=[...new Set(data.scope.split(/\s+/).filter(s=>this.config.scopes.includes(s)))];
  if(!scopes.length)throw new ApiError(403,12001,'未获得请求的数据权限');
  return {access:data.access_token,refresh:data.refresh_token,expiresAt:new Date(Date.now()+data.expires_in*1000),scopes};
 }
}
export type Metric='steps'|'sleep_duration'|'heart_rate'|'activity_duration';
export type SyncPage={nextCursor?:string;coveredFrom:Date;coveredTo:Date};
export interface HealthSyncDriver{
 requiredScopes:Partial<Record<Metric,string>>;
 read(input:{metric:Metric;accessToken:string;from:Date;to:Date;cursor?:string}):Promise<SyncPage>;
 // A verified D04 adapter must provide this atomic sink. No default data writer is installed.
 persist(tx:import('@prisma/client').Prisma.TransactionClient,context:{userId:string;authorizationId:string;generation:number;metric:Metric},page:SyncPage):Promise<{received:number;applied:number}>;
 purge?(tx:import('@prisma/client').Prisma.TransactionClient,context:{userId:string;authorizationId:string;throughGeneration:number}):Promise<void>;
}
