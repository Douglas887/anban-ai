import { User, Store } from '../src/auth/store';
export class MemoryStore implements Store {
 users:User[]=[]; private tail=Promise.resolve();
 async create(user:User){if(this.users.some(u=>u.username===user.username))throw Object.assign(new Error(),{code:10003,status:409});this.users.push(user);}
 async find(username:string){return this.users.find(u=>u.username===username);}
 async findId(id:string){return this.users.find(u=>u.id===id);}
 async locked<T>(id:string, action:(user:User)=>Promise<T>):Promise<T>{
  let release!:()=>void;const previous=this.tail;this.tail=new Promise(r=>release=r);await previous;
  try{const u=this.users.find(u=>u.id===id);if(!u)throw Error('missing');return await action(u);}finally{release();}
 }
}
