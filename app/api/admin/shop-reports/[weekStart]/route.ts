import { checkAdmin } from '@/lib/auth'
import { createClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { parseWeekStart, getWeekEnd, formatWeekStart } from '@/lib/week-utils'
import { format } from 'date-fns'

export async function GET(
  req: NextRequest,
  { params }: { params: { weekStart: string } }
) {
  if (!await checkAdmin()) return NextResponse.json({error:'Admin required'}, {status:403})
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )

  const weekStart = parseWeekStart(params.weekStart)
  const weekEnd   = getWeekEnd(weekStart)
  const wsStr     = formatWeekStart(weekStart)

  const results = await Promise.all([
    supabase.from('shops')
      .select('*')
      .eq('is_active', true)
      .order('sort_order'),
    supabase.from('shop_daily_reports')
      .select('*')
      .gte('report_date', wsStr)
      .lte('report_date', format(weekEnd, 'yyyy-MM-dd')),
    supabase.from('shop_weekly_wages')
      .select('*')
      .eq('week_start', wsStr),
    supabase.from('report_settings')
      .select('*')
      .single(),
    supabase.from('shop_weekly_purchases')
      .select('*')
      .eq('week_start', wsStr),
  ])

  if(results.some(r=>r.error)) return NextResponse.json({error:'Week could not be read'}, {status:500})
  const [shops,daily,wages,settings,purchases]=results.map(r=>r.data)
  return NextResponse.json({
    shops:     shops     ?? [],
    daily:     daily     ?? [],
    wages:     wages     ?? [],
    settings:  settings  ?? null,
    purchases: purchases ?? [],
  })
}


const days=['sun','mon','tue','wed','thu','fri','sat']
const suppliers=['Bega','Bidfood','TWD','TCW','Angliss',"Deb's Bakery",'Coke','Bou Samra','Other']
const fail=(status:number,error:string)=>NextResponse.json({error},{status})
export async function POST(req:NextRequest,{params}:{params:{weekStart:string}}){
  if(!await checkAdmin()) return fail(403,'Admin required')
  const body=await req.json().catch(()=>null), e=body?.edit
  if(!e) return fail(409,'Old weekly form: reload before saving')
  const start=parseWeekStart(params.weekStart), ws=formatWeekStart(start), end=format(getWeekEnd(start),'yyyy-MM-dd')
  const daily=e.kind==='daily', wage=e.kind==='wage', purchase=e.kind==='purchase'
  const fields=daily?['sales','gst','eftpos','cash','paid_out','actual_banking','customer_count','hours']:wage?['wages']:days
  if(!(daily||wage||purchase)||!fields.includes(e.field)||!Number.isFinite(e.before)||!Number.isFinite(e.after)||typeof e.id!=='string'||
    (purchase?!suppliers.includes(e.id):!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(e.id))||
    (daily?(!/^\d{4}-\d{2}-\d{2}$/.test(e.date)||e.date<ws||e.date>end):e.date!==ws)) return fail(400,'Invalid weekly edit')
  const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.SUPABASE_SERVICE_ROLE_KEY!)
  const table=daily?'shop_daily_reports':wage?'shop_weekly_wages':'shop_weekly_purchases'
  const key=daily?{shop_id:e.id,report_date:e.date}:wage?{shop_id:e.id,week_start:ws}:{supplier:e.id,week_start:ws}
  const conflict=()=>fail(409,'Value changed; reload and review')
  for(let attempt=0;attempt<4;attempt++) {
    const read=await db.from(table).select('*').match(key).maybeSingle()
    if(read.error) return fail(500,'Read failed')
    const row=read.data
    if(Number(row?.[e.field] ?? 0)!==e.before) return conflict()
    const update:Record<string,number>={[e.field]:e.after}
    if(purchase) update.amount=Number(days.reduce((sum,d)=>sum+(d===e.field?e.after:Number(row?.[d]??0)),0).toFixed(2))
    if(!row){
      const initial=purchase?Object.fromEntries(days.map(d=>[d,0])):{}
      const ins=await db.from(table).insert({...initial,...key,...update})
      if(ins.error?.code==='23505') continue
      if(ins.error) return fail(500,'Insert failed')
    }else{
      let q=db.from(table).update(update).match(key)
      for(const f of purchase?days:[e.field]) q=row[f]==null?q.is(f,null):q.eq(f,row[f])
      const result=await q.select(e.field)
      if(result.error) return fail(500,'Update failed')
      if(!result.data?.length) continue
    }
    return NextResponse.json({success:true})
  }
  return conflict()
}
