export type Session={id:string; deviceId:string; version:number; refreshHash:string; expires:Date; absolute:Date; revoked:boolean};
export type Device={id:string; key:string; label:string; seen:Date};
export type User={id:string; publicId:string; username:string; passwordHash:string; status:string; version:number; devices:Device[]; sessions:Session[]; onboardingStatus?:string; onboardingStep?:string};
export interface Store {
 create(user:User):Promise<void>;
 find(username:string):Promise<User|undefined>;
 findId(id:string):Promise<User|undefined>;
 locked<T>(id:string,action:(user:User)=>Promise<T>):Promise<T>;
}
export class ApiError extends Error {
 constructor(public status:number,public code:number,message:string){super(message);}
}
