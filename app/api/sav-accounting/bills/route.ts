import { NextRequest,NextResponse } from "next/server";
import { withSavReadonly } from "@/lib/sav-source-db";
export const dynamic="force-dynamic";
const where="o.warehouse_id=1 and o.operation_mode in ('unload','direct_delivery') and lower(trim(coalesce(o.status,''))) not in ('archived','cancelled','canceled','作废','已取消')";
const bill="lower(trim(coalesce(i.status,''))) not in ('void','voided','cancelled','canceled','作废','已取消')";
export async function GET(req:NextRequest){
  const p=req.nextUrl.searchParams;
  try{
    if(p.has("counts"))return NextResponse.json(await withSavReadonly(async c=>(await c.query(`select o.operation_mode kind,count(distinct o.order_id)::int orders,count(i.invoice_id)::int bills
      from public.orders o left join public.invoices i on i.order_id=o.order_id and ${bill} where ${where} group by o.operation_mode`)).rows));
    const kind=p.get("kind"),q=(p.get("q")||"").trim(),page=Number(p.get("page")||1);
    if(!["unload","direct_delivery"].includes(kind||"")||q.length>150||!Number.isSafeInteger(page)||page<1||page>100000)return NextResponse.json({error:"筛选条件无效"},{status:400});
    return NextResponse.json(await withSavReadonly(async c=>{
      const from=`from public.orders o left join public.customers cu on cu.id=o.customer_id where ${where} and o.operation_mode=$1 and
        ($2='' or o.order_number ilike '%'||$2||'%' or cu.name ilike '%'||$2||'%')`;
      const total=(await c.query("select count(*)::int total "+from,[kind,q])).rows[0].total;
      const rows=(await c.query(`with page as (select o.order_id,o.order_date,o.order_number container,cu.name customer,o.pickup_date::date::text pickup ${from}
        order by o.order_date desc nulls last,o.order_id desc limit 50 offset $3)
        select p.order_id::int id,p.container,p.customer,p.pickup,
        coalesce(json_agg(json_build_object('invoice',i.invoice_number,'currency',coalesce(i.currency,'USD'),'cents',round(i.total_amount::numeric*100),'status',i.status) order by i.invoice_id)
        filter(where i.invoice_id is not null),'[]') bills from page p left join public.invoices i on i.order_id=p.order_id and ${bill}
        group by p.order_id,p.order_date,p.customer,p.container,p.pickup order by p.order_date desc nulls last,p.order_id desc`,[kind,q,(page-1)*50])).rows;
      return {total,rows};
    }));
  }catch{return NextResponse.json({error:"SAV 源库账单读取失败，请稍后重试"},{status:503});}
}
