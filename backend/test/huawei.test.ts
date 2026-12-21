import {describe,it,expect} from 'vitest';
import {CredentialVault,HuaweiOAuth,huaweiConfig} from '../src/huawei/provider';
describe('Huawei boundary',()=>{
 it('is disabled unless real application configuration is explicitly provided',()=>{
  expect(huaweiConfig({}).enabled).toBe(false);
  expect(()=>huaweiConfig({HUAWEI_ENABLED:'true'})).toThrow();
 });
 it('binds encrypted credentials to authorization, generation and token kind',()=>{
  const vault=new CredentialVault(Buffer.alloc(32,7).toString('base64'),'test-key');
  const sealed=vault.seal('private-token','auth-a:1:access');
  expect(sealed).not.toContain('private-token');
  expect(vault.open(sealed,'auth-a:1:access','test-key')).toBe('private-token');
  expect(()=>vault.open(sealed,'auth-b:1:access','test-key')).toThrow();
  expect(()=>vault.open(sealed,'auth-a:2:access','test-key')).toThrow();
  expect(()=>vault.open(sealed,'auth-a:1:refresh','test-key')).toThrow();
 });
 it('uses authorization-code exchange without disclosing secret in authorization URL',async()=>{
  const config={enabled:true,clientId:'test-app',clientSecret:'test-secret',redirectUri:'https://example.com/api/v1/huawei/callback',scopes:['https://www.huawei.com/healthkit/step.read'],encryptionKey:Buffer.alloc(32,7).toString('base64'),keyRef:'test-key'};
  const oauth=new HuaweiOAuth(config,async(url,init)=>{
   expect(String(url)).toBe('https://oauth-login.cloud.huawei.com/oauth2/v3/token');
   const body=new URLSearchParams(String(init?.body));expect(body.get('grant_type')).toBe('authorization_code');expect(body.get('code')).toBe('one-use-code');
   return new Response(JSON.stringify({access_token:'upstream-access',refresh_token:'upstream-refresh',expires_in:3600,token_type:'Bearer',scope:config.scopes.join(' ')}),{status:200});
  });
  const url=new URL(oauth.authorizeUrl('opaque-state'));
  expect(url.searchParams.get('state')).toBe('opaque-state');expect(url.toString()).not.toContain('test-secret');
  const result=await oauth.exchange('one-use-code');expect(result.scopes).toEqual(config.scopes);
 });
});
