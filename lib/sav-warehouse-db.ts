import { createHash } from "node:crypto";
import { withSystemClient } from "./system-db";
import { withSavReadonly } from "./sav-source-db";
import { planSavLedger, type SavBill, type SavLedger, type SavMember } from "./sav-warehouse-ledger";
import type { SavWarehouseBook } from "./sav-warehouse-book";
import type { Appointment, Order } from "./warehouse-freight-plan";

const eligible="o.warehouse_id=1 and o.operation_mode='unload' and lower(trim(coalesce(o.status,''))) not in ('archived','cancelled','canceled','void','作废','已取消')";
export async function matchSavBook(book:SavWarehouseBook,source:string) {
  const facts=await withSavReadonly(async c=>{
    const members=await c.query<SavMember>(`select o.order_id::int id,upper(trim(o.order_number)) container,min(ir.planned_unload_at)::date::text unload
      from public.orders o join wms.inbound_receipt ir on ir.order_id=o.order_id
      where ${eligible} and exists(select 1 from public.order_detail od where od.order_id=o.order_id)
      group by o.order_id having min(ir.planned_unload_at)::date between $1 and $2 order by o.order_id`,[book.start,book.end]);
    const orders=await c.query<Order>(`select o.order_id::int id,upper(trim(o.order_number)) container,trim(o.mbl_number) mbl,o.order_date::date::text as day
      from public.orders o where ${eligible} and upper(trim(o.order_number))=any($1::text[])`,[[...new Set(book.charges.map(x=>x.container).filter(Boolean))]]);
    const trips=await c.query<Appointment & {zip:string;outside:number[]}>(`select a.appointment_id::text id,trim(a.reference_number) ref,a.delivery_method method,
      upper(trim(coalesce(l.location_code,l.name))) point,upper(concat_ws(' ',trim(l.state),left(trim(l.postal_code),5))) zip,
      array_agg(distinct o.order_id::int) filter(where o.order_id is not null and not coalesce((${eligible}),false)) outside,a.enabled,a.rejected,
      exists(select 1 from tms.delivery_management dm where dm.appointment_id=a.appointment_id and dm.status='completed') completed,
      coalesce(jsonb_agg(jsonb_build_object('id',o.order_id::int,'container',upper(trim(o.order_number)),'pallets',d.estimated_pallets)
        order by d.id) filter(where d.id is not null),'[]') lines
      from oms.delivery_appointments a left join public.locations l on l.location_id=a.location_id
      left join oms.appointment_detail_lines d on d.appointment_id=a.appointment_id left join public.order_detail od on od.id=d.order_detail_id
      left join public.orders o on o.order_id=od.order_id
      where trim(a.reference_number)=any($1::text[]) group by a.appointment_id,l.location_code,l.name,l.state,l.postal_code`,
      [[...new Set(book.charges.flatMap(x=>[x.ref,x.alternate]).filter(Boolean))]]);
    return {members:members.rows,orders:orders.rows,trips:trips.rows.flatMap(a=>
      a.method==="私仓"&&a.point!==a.zip&&/^[A-Z]{2} \d{5}$/.test(a.zip)?[a,{...a,point:a.zip}]:[a]),
      outside:new Set(trips.rows.flatMap(a=>a.outside||[]))};
  });
  const ledger=planSavLedger(book,source,facts.members,facts.orders,facts.trips);
  for(const group of Object.values(ledger.freight)){
    for(const id of facts.outside){
      for(const d of group.byOrder[id]||[])group.pending.push({...d,reason:"不属于已登记的 SAV 有效拆柜 · "+d.basis});
      delete group.byOrder[id];
    }
  }
  return ledger;
}
const table=`create table if not exists sav_warehouse_periods(start_day date primary key,end_day date not null,
  digest text not null,ledger jsonb not null,confirmed boolean not null default false,created_at timestamptz not null default now())`;
export async function stageSavLedgers(ledgers:SavLedger[],replacePreview=false) {
  return withSystemClient(async c=>{
    await c.query("begin");
    try{
      await c.query(table);
      await c.query("lock table sav_warehouse_periods in share row exclusive mode");
      for(const l of ledgers){
        const json=JSON.stringify(l),digest=createHash("sha256").update(json).digest("hex");
        const existing=await c.query("select digest,confirmed,start_day::text start,end_day::text as end from sav_warehouse_periods where start_day<=$2 and end_day>=$1",[l.start,l.end]);
        if(existing.rowCount){
          const old=existing.rows[0]; if(old.digest===digest)continue;
          if(replacePreview && !old.confirmed && old.start===l.start && old.end===l.end){
            await c.query("update sav_warehouse_periods set ledger=$1::jsonb,digest=$2 where start_day=$3",[json,digest,l.start]); continue;
          }
          throw new Error("已存在相同或重叠的 SAV 周期，不覆盖原数据："+l.start);
        }
        await c.query("insert into sav_warehouse_periods(start_day,end_day,digest,ledger) values($1,$2,$3,$4::jsonb)",[l.start,l.end,digest,json]);
      }
      await c.query("commit");
    }catch(e){await c.query("rollback");throw e;}
  });
}
export async function readSavLedgers(){
  return withSystemClient(async c=>{
    if(!(await c.query("select to_regclass('sav_warehouse_periods') ok")).rows[0].ok)return [];
    return (await c.query<{ledger:SavLedger;digest:string;confirmed:boolean}>("select ledger,digest,confirmed from sav_warehouse_periods order by start_day")).rows;
  });
}
export async function confirmSavLedger(start:string,digest:string){
  return withSystemClient(async c=>Boolean((await c.query("update sav_warehouse_periods set confirmed=true where start_day=$1 and digest=$2 returning start_day",[start,digest])).rowCount));
}
export async function readSavBills(ids:number[]){
  return withSavReadonly(async c=>(await c.query<SavBill>(`select i.order_id::int id,i.invoice_number invoice,round(i.total_amount::numeric*100)::int cents,upper(coalesce(i.currency,'USD')) currency,lower(trim(coalesce(i.status,''))) status
    from public.invoices i join public.orders o on o.order_id=i.order_id where ${eligible} and o.order_id=any($1::bigint[])
    and lower(trim(coalesce(i.status,''))) not in ('void','voided','cancelled','canceled','作废','已取消') order by i.invoice_id`,[ids])).rows);
}
export async function readSavOrderInfo(ids:number[],start:string,end:string){
  return withSavReadonly(async c=>(await c.query<{id:number;container:string;customer:string|null;pickup:string|null}>(`
    select o.order_id::int id,upper(trim(o.order_number)) container,cu.name customer,o.pickup_date::date::text pickup
    from public.orders o left join public.customers cu on cu.id=o.customer_id where ${eligible}
    and (o.order_id=any($1::bigint[]) or o.pickup_date::date between $2::date and $3::date) order by o.order_id`,[ids,start,end])).rows);
}
