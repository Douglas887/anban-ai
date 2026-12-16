import { randomUUID,randomInt,randomBytes,scrypt as derive,timingSafeEqual,createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { SignJWT,jwtVerify } from 'jose';
import { Store,User,Session,ApiError } from './store';
const scrypt=promisify(derive);
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const day=86400000;
export async function passwordHash(value:string){const salt=randomBytes(16).toString('hex');return salt+':'+(await scrypt(value,salt,64) as Buffer).toString('hex');}
async function matches(value:string,stored:string){const [salt,key]=stored.split(':');const actual=await scrypt(value,salt,64) as Buffer;return timingSafeEqual(actual,Buffer.from(key,'hex'));}
type Login={username:string;password:string;device_id:string;device_name:string};
export class AuthService {
 private key:Uint8Array;
 constructor(private store:Store,secret:string,private clock=()=>new Date()){
  if(secret.length<32)throw Error('JWT_SECRET must contain at least 32 characters');
  this.key=new TextEncoder().encode(secret);
 }
 private fail(code=10004):never {throw new ApiError(401,code,'身份认证已失效');}
 private public(u:User){return {public_id:u.publicId,username:u.username};}
 async register(input:Login){
  const u:User={id:randomUUID(),publicId:'AB'+randomInt(10000000,100000000),username:input.username.toLowerCase(),passwordHash:await passwordHash(input.password),status:'active',version:0,devices:[],sessions:[]};
  await this.store.create(u);return this.login(input);
 }
 async login(input:Login){
  const u=await this.store.find(input.username.toLowerCase());
  if(!u||u.status!=='active'||!await matches(input.password,u.passwordHash))return this.fail();
  return this.store.locked(u.id,async current=>{
   if(current.passwordHash!==u.passwordHash||current.status!=='active')return this.fail();
   current.version++;for(const s of current.sessions)s.revoked=true;
   const now=this.clock();let device=current.devices.find(d=>d.key===hash(input.device_id));
   if(!device){device={id:randomUUID(),key:hash(input.device_id),label:input.device_name,seen:now};current.devices.push(device);}else{device.seen=now;device.label=input.device_name;}
   const session:Session={id:randomUUID(),deviceId:device.id,version:current.version,refreshHash:'',expires:new Date(+now+30*day),absolute:new Date(+now+90*day),revoked:false};
   current.sessions.push(session);return this.issue(current,session);
  });
 }
 private async issue(u:User,s:Session){
  const now=this.clock(),expires=new Date(Math.min(+now+30*day,+s.absolute));
  const accessExpires=new Date(Math.min(+now+30*60000,+expires));
  const refresh=u.id+'.'+randomBytes(32).toString('base64url');s.refreshHash=hash(refresh);s.expires=expires;
  const token=await new SignJWT({sid:s.id,v:s.version}).setProtectedHeader({alg:'HS256'}).setSubject(u.id).setIssuer('anban').setAudience('anban-app').setIssuedAt(Math.floor(+now/1000)).setExpirationTime(Math.floor(+accessExpires/1000)).sign(this.key);
  return {user:this.public(u),access_token:token,refresh_token:refresh,access_expires_at:accessExpires.toISOString(),refresh_expires_at:expires.toISOString(),absolute_expires_at:s.absolute.toISOString(),onboarding:{status:u.onboardingStatus??'pending',...(u.onboardingStep?{step:u.onboardingStep}:{})}};
 }
 private valid(u:User,s:Session|undefined){return u.status==='active'&&s&&!s.revoked&&s.version===u.version&&+s.expires>+this.clock()&&+s.absolute>+this.clock();}
 private async claims(token:string){
  try{return (await jwtVerify(token,this.key,{issuer:'anban',audience:'anban-app',algorithms:['HS256'],currentDate:this.clock()})).payload;}catch{return this.fail(10001);}
 }
 async identity(token:string){const c=await this.claims(token),u=await this.store.findId(c.sub!);if(!u||!this.valid(u,u.sessions.find(s=>s.id===c.sid)))return this.fail(10002);return this.public(u);}
 async authorize(token:string){
  const c=await this.claims(token),u=await this.store.findId(c.sub!);
  if(!u||!this.valid(u,u.sessions.find(s=>s.id===c.sid)))return this.fail(10002);
  return {id:u.id,sessionId:String(c.sid),version:u.version};
 }
 async refresh(token:string){
  const id=token.split('.')[0];if(!id||!await this.store.findId(id))return this.fail();
  return this.store.locked(id,async u=>{const s=u.sessions.find(s=>s.refreshHash===hash(token));if(!this.valid(u,s))return this.fail();return this.issue(u,s!);});
 }
 async logout(token:string){
  const c=await this.claims(token);await this.identity(token);
  await this.store.locked(c.sub!,async u=>{if(!this.valid(u,u.sessions.find(s=>s.id===c.sid)))return this.fail(10002);u.version++;u.sessions.forEach(s=>s.revoked=true);});return {changed:true};
 }
 async changePassword(token:string,old:string,next:string){
  const c=await this.claims(token);await this.identity(token);const nextHash=await passwordHash(next);
  await this.store.locked(c.sub!,async u=>{if(!this.valid(u,u.sessions.find(s=>s.id===c.sid)))return this.fail(10002);if(!await matches(old,u.passwordHash))return this.fail();u.passwordHash=nextHash;u.version++;u.sessions.forEach(s=>s.revoked=true);});
  return {changed:true};
 }
 async devices(token:string){const c=await this.claims(token);await this.identity(token);const u=(await this.store.findId(c.sub!))!,s=u.sessions.find(s=>s.id===c.sid)!;return u.devices.map(d=>({id:d.id,label:d.label,last_seen_at:d.seen.toISOString(),current:d.id===s.deviceId}));}
}
