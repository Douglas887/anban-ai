import {it,expect} from 'vitest';
import {createServer} from 'node:http';
import {configure} from '../src/app';

it('keeps idle HTTP connections alive beyond a 30 second interaction gap',()=>{
 const server=createServer();
 const app:any={getHttpServer:()=>server,setGlobalPrefix(){},use(){},useGlobalFilters(){},useGlobalInterceptors(){},enableShutdownHooks(){}};
 configure(app);
 expect(server.keepAliveTimeout).toBeGreaterThan(30000);
});
