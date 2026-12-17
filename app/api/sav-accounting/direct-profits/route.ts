import {NextRequest, NextResponse} from "next/server";
import {withSavReadonly} from "@/lib/sav-source-db";
import {withSystemClient} from "@/lib/system-db";
import {savBillingScope} from "@/lib/sav-order-scope";
import {readSavDirectPricing, savDirectInputs} from "@/lib/sav-direct-price-db";
import {directProfitRow, type SavDirectSource} from "@/lib/sav-direct-profit";
import {readDestinationMetrics} from "@/lib/container-destination-db";
import {emptyDestinationMetrics} from "@/lib/container-destination-mix";

export const dynamic="force-dynamic";
const dateFields={pickup:"o.pickup_date",order:"o.order_date"} as const;
function validDay(s:string){
  const d=new Date(s);
  return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
}
export async function GET(req:NextRequest){
  const p=req.nextUrl.searchParams;
  try {
    if(p.get("view")==="periods") {
      const periods=await withSystemClient(async c=>(await c.query("select to_regclass('sav_warehouse_periods') as tbl")).rows[0].tbl
        ? (await c.query("select start_day::text as start,end_day::text as end from sav_warehouse_periods order by start_day desc")).rows : []);
      return NextResponse.json({periods});
    }
    const field=p.get("field")??"pickup", from=p.get("from")||null, to=p.get("to")||null;
    if(!Object.hasOwn(dateFields,field)||(from&&!validDay(from))||(to&&!validDay(to))||(from&&to&&from>to))
      return NextResponse.json({error:"日期筛选无效"},{status:400});
    const col=dateFields[field as keyof typeof dateFields];
    const {rates,transfers}=await readSavDirectPricing();
    const rows=await withSavReadonly(async c=>{
      const {rows:orders}=await c.query<SavDirectSource>(`select o.order_id::int id,o.order_number as container,cu.name as customer,
        o.pickup_date::date::text pickup,o.order_date::date::text as "orderDay",o.eta_date::date::text eta,
        o.return_deadline::date::text as "returnDeadline",coalesce(b.bills,'[]'::json) as bills
        from public.orders o left join public.customers cu on cu.id=o.customer_id
        left join lateral (select json_agg(json_build_object('id',i.invoice_id::int,'invoice',i.invoice_number,'type',lower(i.invoice_type),
          'currency',upper(trim(i.currency)),'cents',round(i.total_amount::numeric*100),'status',lower(i.status),
          'settlement',ar.settlement) order by i.invoice_id) bills from public.invoices i
          left join lateral (select case when count(*)=0 then null
            when bool_and(lower(coalesce(r.status,''))='closed' or coalesce(r.balance<=0,false)) then 'closed'
            when bool_or(lower(coalesce(r.status,'')) in ('partial','closed') or r.balance<=0 or r.allocated_amount>0) then 'partial'
            else 'open' end as settlement from public.receivables r where r.invoice_id=i.invoice_id) ar on true
          where i.order_id=o.order_id and lower(trim(coalesce(i.status,''))) not in ('void','voided','cancelled','canceled','作废','已取消')) b on true
        where ${savBillingScope} and o.operation_mode='direct_delivery'
        and ($1::date is null or ${col} >= $1::date) and ($2::date is null or ${col} < $2::date + 1)
        order by ${col} desc nulls last,o.order_id desc`,[from,to]);
      const ids=orders.map(r=>r.id),inputs=await savDirectInputs(c,ids),destinations=await readDestinationMetrics(c,ids,"sav");
      return orders.map(r=>{
        const {points,base,postcodes,share}=inputs(r.id);
        return directProfitRow(r,points,rates,destinations.get(r.id)??emptyDestinationMetrics,transfers,base,postcodes,share);
      });
    });
    return NextResponse.json({rows});
  } catch {return NextResponse.json({error:"SAV 直送核算数据读取失败，请刷新重试"},{status:503});}
}
