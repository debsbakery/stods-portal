// Accept only a closed version-1 practice backup, never the entries-only export.
type Entry = {date:string;id:string;practiceVanId:string;kind:string;method:string;cents:number;items:{price:number}[]}
type Backup = {version:number;practiceOnly:boolean;van:string;unit:string;currency:string;selectedDate:string;entries:Entry[];close:{date:string;closedAt:string;float:number;count:number;paidOut:number;expected:number;variance:number;bankedCents?:number;nextFloatCents?:number;totals:Record<string,number>}}
const check=(ok:unknown,msg:string)=>{if(!ok)throw Error(msg)}
const cents=(v:number)=>Number.isSafeInteger(v)&&v>=0
export function reconcile(input:unknown,van:string){
 const b=input as Backup, d=b?.selectedDate,c=b?.close
 check(['kylie','lily'].includes(van)&&b?.van===van&&b.practiceOnly===true&&b.version===1&&b.unit==='cents'&&b.currency==='AUD','Choose the closed practice backup for this van (AUD cents).')
 check(/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d&&c?.date===d&&c.closedAt&&Array.isArray(b.entries),'No matching closed date.')
 let cash=0,card=0,account=0,rc=0,rd=0; const ids=new Set<string>()
 for(const e of b.entries.filter(e=>e.date===d)){
  check(e.practiceVanId===van&&typeof e.id==='string'&&e.id&&!ids.has(e.id)&&cents(e.cents),'Invalid or repeated entry.');ids.add(e.id)
  if(e.kind==='Sale'){check(Array.isArray(e.items)&&e.items.every(i=>cents(i.price))&&e.items.reduce((n,i)=>n+i.price,0)===e.cents,'Sale items do not reconcile.');if(e.method==='Cash')cash+=e.cents;else if(e.method==='Card')card+=e.cents;else if(e.method==='Account')account+=e.cents;else throw Error('Unknown sale method.')}
  else if(e.kind==='Repayment'&&e.method==='Cash')rc+=e.cents;else if(e.kind==='Repayment'&&e.method==='Card')rd+=e.cents;else throw Error('Unknown entry type.')
 }
 const totals={cash,card,account,rc,rd,sales:cash+card+account,taken:cash+rc,cardTaken:card+rd,entries:ids.size}
 check(Object.entries(totals).every(([k,v])=>cents(v)&&c.totals?.[k]===v),'Entries do not match the saved close.')
 check([c.float,c.count,c.paidOut].every(cents)&&c.expected===c.float+totals.taken-c.paidOut&&c.variance===c.count-c.expected,'Drawer does not reconcile.')
 if(c.bankedCents!==undefined||c.nextFloatCents!==undefined)check(cents(c.bankedCents!)&&cents(c.nextFloatCents!)&&(c.bankedCents! + c.nextFloatCents!) === c.count,'Banking does not reconcile.')
 return {date:d,issued:account,cash:rc,card:rd}
}
// Strip names, sites, directory and other days before transmission.
export function minimalBackup(input:unknown){const b=input as Backup;const c=b.close;return {van:b.van,version:b.version,practiceOnly:b.practiceOnly,currency:b.currency,unit:b.unit,selectedDate:b.selectedDate,close:{date:c.date,closedAt:c.closedAt,float:c.float,count:c.count,paidOut:c.paidOut,expected:c.expected,variance:c.variance,bankedCents:c.bankedCents,nextFloatCents:c.nextFloatCents,totals:Object.fromEntries(['cash','card','account','rc','rd','sales','taken','cardTaken','entries'].map(k=>[k,c.totals[k]]))},entries:b.entries.filter(e=>e.date===b.selectedDate).map(e=>({date:e.date,id:e.id,practiceVanId:e.practiceVanId,kind:e.kind,method:e.method,cents:e.cents,items:e.items?.map(i=>({price:i.price}))}))}}
export type Day={day:string;opening:number;issued:number;cash:number;card:number}
export function weekly(dates:string[],carry:number,days:Day[]){let bal=carry;return dates.map(date=>{const x=days.find(x=>x.day===date);bal+=(x?.opening||0)+(x?.issued||0)-(x?.cash||0)-(x?.card||0);return {issued:x?.issued||0,cash:x?.cash||0,card:x?.card||0,balance:bal}})}
