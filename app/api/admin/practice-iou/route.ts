import {checkAdmin} from '@/lib/auth'
import {createClient} from '@supabase/supabase-js'
import {NextRequest,NextResponse} from 'next/server'
import {reconcile} from '@/lib/practice-iou'
export const dynamic='force-dynamic'
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}})
const db=()=>createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.SUPABASE_SERVICE_ROLE_KEY!)
export async function GET(req:NextRequest){
 if(!await checkAdmin())return json({error:'Admin required'},403)
 const v=req.nextUrl.searchParams.get('van')||'',s=req.nextUrl.searchParams.get('start')||''
 if(!['kylie','lily'].includes(v)||!/^\d{4}-\d{2}-\d{2}$/.test(s))return json({error:'Invalid week or van'},400)
 const {data,error}=await db().rpc('practice_iou_week',{v,s});return error?json({error:'Practice ledger unavailable'},503):json(data)
}
export async function POST(req:NextRequest){
 if(!await checkAdmin())return json({error:'Admin required'},403)
 if(req.headers.get('origin')!==req.nextUrl.origin)return json({error:'Origin mismatch'},403)
 try{const {van,backup,opening}=await req.json();const a=reconcile(backup,van)
 if(!Number.isSafeInteger(opening)||opening<0)return json({error:'Invalid opening balance'},400)
 const {data,error}=await db().rpc('practice_iou_post',{v:van,d:a.date,o:opening,i:a.issued,c:a.cash,k:a.card});if(error)return json({error:'Practice ledger unavailable'},503)
 return data==='Imported'||data==='Already imported'?json({message:data}):json({error:data},409)
 }catch{return json({error:'Invalid closed practice backup'},400)}
}
