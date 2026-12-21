import { describe, it, expect } from 'vitest';
import { AuthService } from '../src/auth/service';
import { MemoryStore } from './store';
const input = (username='Student_01') => ({ username, password:'test-password-only', device_id:'install-1', device_name:'Android', agreement_accepted:true });
function setup() { let time=Date.parse('2026-12-16T00:00:00Z'); const store=new MemoryStore(); return {service:new AuthService(store,'x'.repeat(48),()=>new Date(time)),store,advance:(days:number)=>time+=days*86400000}; }
describe('authentication lifecycle',()=>{
 it('serializes simultaneous refresh and never accepts an expired access token',async()=>{
  const {service,advance}=setup();const a=await service.register(input());
  const results=await Promise.allSettled([service.refresh(a.refresh_token),service.refresh(a.refresh_token)]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  advance(1);
  await expect(service.identity(a.access_token)).rejects.toMatchObject({code:10001});
 });
 it('normalizes account and rejects duplicate registration',async()=>{
  const {service}=setup(); const s=await service.register(input()); expect(s.user.username).toBe('student_01'); expect(s.user.public_id).toMatch(/^AB[0-9]{8}$/);
  await expect(service.register(input('student_01'))).rejects.toMatchObject({code:10003});
 });
 it('invalidates the old device even with an unexpired JWT',async()=>{
  const {service}=setup(); const a=await service.register(input()); const b=await service.login({...input(),device_id:'install-2'});
  await expect(service.identity(a.access_token)).rejects.toMatchObject({code:10002});
  expect((await service.identity(b.access_token)).public_id).toBe(a.user.public_id);
 });
 it('rotates refresh once, rejecting replay',async()=>{
  const {service}=setup(); const a=await service.register(input()); const b=await service.refresh(a.refresh_token);
  await expect(service.refresh(a.refresh_token)).rejects.toMatchObject({code:10004});
  expect((await service.identity(b.access_token)).username).toBe('student_01');
 });
 it('caps rolling refresh at 90 days and expires idle sessions',async()=>{
  const {service,advance}=setup(); let s=await service.register(input()); const cutoff=s.absolute_expires_at;
  for(let i=0;i<3;i++){advance(29);s=await service.refresh(s.refresh_token);}
  expect(s.refresh_expires_at).toBe(cutoff); advance(3);
  await expect(service.refresh(s.refresh_token)).rejects.toMatchObject({code:10004});
  const fresh=setup();const other=await fresh.service.register(input());fresh.advance(31);
  await expect(fresh.service.refresh(other.refresh_token)).rejects.toMatchObject({code:10004});
 });
 it('requires the old password and revokes sessions on password change',async()=>{
  const {service}=setup();const a=await service.register(input());
  await expect(service.changePassword(a.access_token,'incorrect','replacement-password')).rejects.toMatchObject({code:10004});
  await service.changePassword(a.access_token,input().password,'replacement-password');
  await expect(service.identity(a.access_token)).rejects.toMatchObject({code:10002});
  await expect(service.login(input())).rejects.toMatchObject({code:10004});
  expect((await service.login({...input(),password:'replacement-password'})).user.username).toBe('student_01');
 });
 it('logout rejects both access and refresh, hashes credentials',async()=>{
  const {service,store}=setup();const a=await service.register(input());
  expect(JSON.stringify(store.users)).not.toContain(input().password);
  expect(JSON.stringify(store.users)).not.toContain(a.refresh_token);
  await service.logout(a.access_token);
  await expect(service.identity(a.access_token)).rejects.toMatchObject({code:10002});
  await expect(service.refresh(a.refresh_token)).rejects.toMatchObject({code:10004});
 });
});
