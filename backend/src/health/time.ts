import {ApiError} from '../auth/store';
const formatters=new Map<string,Intl.DateTimeFormat>(),midnights=new Map<string,number>();
export function validDay(day:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
 const at=new Date(day+'T00:00:00Z');return Number.isFinite(+at)&&at.toISOString().slice(0,10)===day&&Number(day.slice(0,4))>=1000;
}
export function localDay(at:Date,tz:string){
 let formatter=formatters.get(tz);
 if(!formatter){try{formatter=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'});}catch{throw new ApiError(400,90001,'时区无效');}if(formatters.size>=64)formatters.delete(formatters.keys().next().value!);formatters.set(tz,formatter);}
 const p=Object.fromEntries(formatter.formatToParts(at).map(x=>[x.type,x.value]));return p.year.padStart(4,'0')+'-'+p.month+'-'+p.day;
}
export function addDays(day:string,n:number){if(!validDay(day))throw new ApiError(400,90001,'日期无效');return new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);}
export function midnight(day:string,tz:string){
 if(!validDay(day))throw new ApiError(400,90001,'日期无效');
 const key=tz+':'+day,cached=midnights.get(key);if(cached!==undefined)return new Date(cached);
 const center=Date.parse(day+'T00:00:00Z');let lo=center-36*3600000,hi=center+36*3600000;
 while(lo<hi){const mid=Math.floor((lo+hi)/2);if(localDay(new Date(mid),tz)<day)lo=mid+1;else hi=mid;}
 if(localDay(new Date(lo),tz)!==day)throw new ApiError(400,90001,'该时区不存在此自然日');
 if(midnights.size>=2048)midnights.delete(midnights.keys().next().value!);midnights.set(key,lo);return new Date(lo);
}
export function dayBounds(day:string,tz:string){return {start:midnight(day,tz),end:midnight(addDays(day,1),tz)};}
export function calendarDays(start:string,end:string,max=366){
 if(!validDay(start)||!validDay(end)||start>end)throw new ApiError(400,90001,'日期范围无效');
 const length=(Date.parse(end)-Date.parse(start))/86400000+1;
 if(length>max)throw new ApiError(400,90001,'日期范围过大');
 return Array.from({length},(_,i)=>addDays(start,i));
}
