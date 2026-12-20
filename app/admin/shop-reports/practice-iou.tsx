'use client'
import {useEffect,useState} from 'react'
import {minimalBackup,reconcile,weekly,Day} from '@/lib/practice-iou'
const money=(c:number)=>new Intl.NumberFormat('en-AU',{style:'currency',currency:'AUD'}).format(c/100)
type Week={started:boolean;carry:number;days:Day[]}
const rows=[['New IOUs','issued'],['Cash repayments','cash'],['Card repayments','card'],['Total IOU outstanding','balance']] as const
export default function PracticeIOU({van,dates,headers}:{van:string;dates:string[];headers:string[]}){
 const [week,setWeek]=useState<Week|null>(null),[msg,setMsg]=useState(''),[file,setFile]=useState<File|null>(null),[opening,setOpening]=useState(''),[busy,setBusy]=useState(false),[tick,reload]=useState(0)
 const start=dates[0];useEffect(()=>{let active=true;setWeek(null);fetch(`/api/admin/practice-iou?van=${van}&start=${start}`,{cache:'no-store'}).then(async r=>{if(!r.ok)throw Error();const w=await r.json();if(active)setWeek(w)}).catch(()=>{if(active)setMsg('Practice ledger unavailable. Check sign-in and staging setup.')});return()=>{active=false}},[van,start,tick]);
 async function post(){if(!file||!week||busy)return;setBusy(true);try{
 if(file.size>4000000)throw Error('File exceeds the 4 MB practice import limit.');const b=JSON.parse(await file.text()),a=reconcile(b,van);if(!dates.includes(a.date))throw Error('Open the report week containing '+a.date+'.');
 if(opening&&!/^\d+(\.\d{1,2})?$/.test(opening))throw Error('Enter an opening amount in dollars, for example 12.50.');const o=week.started?0:Math.round(Number(opening)*100);if(!Number.isSafeInteger(o))throw Error('Invalid opening amount.');
 if(!window.confirm(`${van} · ${a.date}\nNew IOUs ${money(a.issued)} · cash repayments ${money(a.cash)} · card repayments ${money(a.card)}${week.started?'':'\nOpening IOUs '+money(o)}\nSave to the practice ledger only?`))return;
 const r=await fetch('/api/admin/practice-iou',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({van,backup:minimalBackup(b),opening:o})});const j=await r.json();if(!r.ok)throw Error(j.error||'Import failed');setMsg(j.message);setOpening('');setWeek(null);reload(t=>t+1)
 }catch(e){setMsg(e instanceof Error?e.message:'Import failed')}finally{setBusy(false)}}
 const values=week?weekly(dates,week.carry,week.days):[]
 return <section className="p-4 border-b bg-blue-50"><h3 className="font-semibold">Practice IOU ledger</h3><p className="text-sm">Import closed days oldest first. No live sales or banking figures are changed.</p>
 {week&&<><table className="my-3 w-full text-sm"><thead><tr><th className="text-left">IOUs (AUD)</th>{headers.map(h=><th key={h}>{h}</th>)}<th>Week</th></tr></thead><tbody>{rows.map(([label,k])=><tr key={k}><th className="text-left">{label}</th>{values.map((v,i)=><td className="text-center" key={dates[i]}>{money(v[k])}</td>)}<td className="text-center font-semibold">{money(k==='balance'?values[values.length-1].balance:values.reduce((n,v)=>n+v[k],0))}</td></tr>)}</tbody></table>
 {!week.started&&<label className="block">First-day opening IOUs ($) <input className="border" inputMode="decimal" placeholder="0.00" value={opening} onChange={e=>setOpening(e.target.value)}/></label>}
 <label className="block my-2">Closed practice backup (.json) <input type="file" accept=".json" onChange={e=>setFile(e.target.files?.[0]||null)}/></label><button type="button" className="underline" disabled={!file||busy} onClick={post}>Review and import IOUs</button></>}
 <p role="status">{msg||(!week?'Loading practice ledger…':'')}</p></section>
}
