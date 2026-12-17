import { NextRequest,NextResponse } from "next/server";
import { withSavReadonly } from "@/lib/sav-source-db";
import { savBillingScope as where } from "@/lib/sav-order-scope";
import { readDestinationMetrics } from "@/lib/container-destination-db";
import { emptyDestinationMetrics } from "@/lib/container-destination-mix";
import { applyProfitMetrics,needsDestinationMetrics,readProfitMetricQuery } from "@/lib/profit-metrics";
import { estimateSavDirect } from "@/lib/sav-direct-price";
import { readSavDirectPricing,readSavDirectRates,savDirectInputs } from "@/lib/sav-direct-price-db";
export const dynamic="force-dynamic";
const bill="lower(trim(coalesce(i.status,''))) not in ('void','voided','cancelled','canceled','作废','已取消')";
export async function GET(req:NextRequest){
  const p=req.nextUrl.searchParams;
  try{
    if(p.get("view")==="direct-rates")return NextResponse.json({rates:await readSavDirectRates()});
    if(p.has("counts"))return NextResponse.json(await withSavReadonly(async c=>(await c.query(`select o.operation_mode kind,count(distinct o.order_id)::int orders,count(i.invoice_id)::int bills
      from public.orders o left join public.invoices i on i.order_id=o.order_id and ${bill} where ${where} group by o.operation_mode`)).rows));
    const kind=p.get("kind"),q=(p.get("q")||"").trim(),page=Number(p.get("page")||1);
    if(!["unload","direct_delivery"].includes(kind||"")||q.length>150||!Number.isSafeInteger(page)||page<1||page>100000)return NextResponse.json({error:"筛选条件无效"},{status:400});
    const profit=p.get("view")==="profit"&&kind==="direct_delivery";
    const metrics=readProfitMetricQuery(p);
    // A quoted base is not a posted expense or proof of a domestic share.
    if(profit&&metrics.netProfit.value!=="")return NextResponse.json({total:0,rows:[]});
    const fullSearch=profit&&needsDestinationMetrics(metrics);
    const {rates,transfers}=profit?await readSavDirectPricing():{rates:[],transfers:[]};
    return NextResponse.json(await withSavReadonly(async c=>{
      const from=`from public.orders o left join public.customers cu on cu.id=o.customer_id where ${where} and o.operation_mode=$1 and
        ($2='' or o.order_number ilike '%'||$2||'%' or cu.name ilike '%'||$2||'%')`;
      const offset=(page-1)*50;
      const candidates=(await c.query<{id:number;container:string;customer:string|null;pickup:string|null}>(`select o.order_id::int id,o.order_number container,cu.name customer,o.pickup_date::date::text pickup ${from}
        order by o.order_date desc nulls last,o.order_id desc ${fullSearch?"":"limit 50 offset $3"}`,fullSearch?[kind,q]:[kind,q,offset])).rows;
      const destinations=profit?await readDestinationMetrics(c,candidates.map(r=>r.id),"sav"):null;
      const values=(id:number)=>destinations?.get(id)??emptyDestinationMetrics;
      const matches=fullSearch?applyProfitMetrics(candidates,metrics,row=>({netProfit:null,...values(row.id)})):candidates;
      const visible=fullSearch?matches.slice(offset,offset+50):candidates;
      const inputs=profit?await savDirectInputs(c,visible.map(r=>r.id)):null;
      const total=fullSearch?matches.length:(await c.query("select count(*)::int total "+from,[kind,q])).rows[0].total;
      const invoices=await c.query(`select i.order_id::int id,
        json_agg(json_build_object('invoice',i.invoice_number,'currency',coalesce(i.currency,'USD'),'cents',round(i.total_amount::numeric*100),'status',i.status) order by i.invoice_id) bills
        from public.invoices i where i.order_id=any($1::bigint[]) and ${bill} group by i.order_id`,[visible.map(r=>r.id)]);
      const bills=new Map(invoices.rows.map(r=>[r.id,r.bills]));
      return {total,rows:visible.map(r=>{
        const input=inputs?.(r.id);
        return {...r,bills:bills.get(r.id)??[],...(input?{...values(r.id),
          directEstimate:estimateSavDirect(r.pickup,input.points,rates,r,transfers,input.base,input.postcodes)}:{})};
      })};
    }));
  }catch{return NextResponse.json({error:"SAV 源库账单读取失败，请稍后重试"},{status:503});}
}
