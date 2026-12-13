import { createHash } from "node:crypto";
import { withSystemClient } from "./system-db";
import { withSavReadonly } from "./sav-source-db";
import { savUnloadScope as eligible, savBillingScope } from "./sav-order-scope";
import { planSavLedger, type SavBill, type SavLedger, type SavMember } from "./sav-warehouse-ledger";
import type { SavWarehouseBook } from "./sav-warehouse-book";
import {truck,type Order} from "./warehouse-freight-plan";
import {emptySavStops,recoverSavLtl,type EmptyStop,type LtlEvidence} from "./sav-ltl-recovery";
import type {PoolClient} from "pg";
import {readFreightAppointments} from "./warehouse-freight-source";
import {drayLookupNumbers,freightReferences} from "./warehouse-freight-rules";
import {savDirectPoints} from "./sav-direct-price-db";

async function readLtlEvidence(c:PoolClient,stops:EmptyStop[]){
  // Fetch only relevant days. Keep shipment status separate from pallet lines.
  const {rows}=await c.query<LtlEvidence>(`select a.appointment_id::text id,trim(a.reference_number) ref,
    a.location_id::text location,a.confirmed_start::date::text as day,coalesce(a.warehouse_notes,'') "warehouseNote",
    concat_ws(' ',a.notes,a.warehouse_notes) notes,
    coalesce((select bool_and(s.status='completed') from wms.outbound_shipments s
      where s.appointment_id=a.appointment_id),false) shipped,
    coalesce((select jsonb_agg(jsonb_build_object('id',o.order_id::int,'container',upper(trim(o.order_number)),
      'pallets',d.estimated_pallets,'notes',coalesce(od.notes,'')))
      from oms.appointment_detail_lines d left join public.order_detail od on od.id=d.order_detail_id
      left join public.orders o on o.order_id=od.order_id and ${eligible}
      where d.appointment_id=a.appointment_id),'[]'::jsonb) as lines
    from oms.delivery_appointments a
    where a.appointment_id=any($1::bigint[]) or
      (a.delivery_method='LTL' and a.enabled and not coalesce(a.rejected,false) and
        exists(select 1 from unnest($2::date[]) as t(day) where a.confirmed_start::date between t.day+1 and t.day+7))
    order by a.appointment_id`,[stops.map(s=>s.source.id),[...new Set(stops.map(s=>s.day))]]);
  return rows;
}

export async function matchSavBook(book:SavWarehouseBook,source:string) {
  return withSavReadonly(async c=>{
    const members=await c.query<SavMember>(`select o.order_id::int id,upper(trim(o.order_number)) container,min(ir.planned_unload_at)::date::text unload
      from public.orders o join wms.inbound_receipt ir on ir.order_id=o.order_id
      where ${eligible} and exists(select 1 from public.order_detail od where od.order_id=o.order_id)
      group by o.order_id having min(ir.planned_unload_at)::date between $1 and $2 order by o.order_id`,[book.start,book.end]);
    const orders=await c.query<Order>(`select o.order_id::int id,upper(trim(o.order_number)) container,trim(o.mbl_number) mbl,o.order_date::date::text as day,
      o.operation_mode as mode from public.orders o where ${savBillingScope} and upper(trim(o.order_number))=any($1::text[])`,[drayLookupNumbers(book.charges)]);
    const legacyDays=[...new Set(book.charges.flatMap(c=>c.legacyTruck&&c.trip?.day?[c.trip.day]:[]))];
    const trips=await readFreightAppointments(c,freightReferences(book.charges),legacyDays);
    const directIds=new Set<number>();
    for(const a of trips)for(const l of a.lines)if(l.id&&l.mode==="direct_delivery")directIds.add(l.id);
    const directPoints=await savDirectPoints(c,[...directIds]);
    const ledger=planSavLedger(book,source,members.rows,orders.rows,trips,directPoints);
    const group=ledger.freight[truck];
    const stops=emptySavStops(group,book.charges,trips);
    if(stops.length)recoverSavLtl(group,book.charges,trips,stops,await readLtlEvidence(c,stops));
    return ledger;
  });
}

const table=`create table if not exists sav_warehouse_periods(start_day date primary key,end_day date not null,
  digest text not null,ledger jsonb not null,confirmed boolean not null default false,created_at timestamptz not null default now())`;
export async function stageSavLedgers(ledgers:SavLedger[],replaceDigests?:ReadonlyMap<string,string>) {
  return withSystemClient(async c=>{
    await c.query("begin");
    try{
      await c.query(table);
      await c.query("lock table sav_warehouse_periods in share row exclusive mode");
      for(const l of ledgers){
        const json=JSON.stringify(l),digest=createHash("sha256").update(json).digest("hex");
        for(const t of l.directTransfers??[]){
          const duplicate=await c.query(`select 1 from sav_warehouse_periods where start_day<>$1
            and ledger->'directTransfers' @> $2::jsonb`,[l.start,JSON.stringify([{orderId:t.orderId}])]);
          if(duplicate.rowCount)throw new Error("其他周期已转入直送送货价，不能重复登记："+t.container);
        }
        const existing=await c.query("select digest,confirmed,start_day::text start,end_day::text as end from sav_warehouse_periods where start_day<=$2 and end_day>=$1",[l.start,l.end]);
        if(existing.rowCount){
          const old=existing.rows[0]; if(old.digest===digest)continue;
          if(replaceDigests?.get(l.start)===old.digest && !old.confirmed && old.start===l.start && old.end===l.end){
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
