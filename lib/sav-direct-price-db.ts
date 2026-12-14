import type {PoolClient} from "pg";
import {withSystemClient} from "./system-db";
import {directLocationKeys,type SavDirectBase,type SavDirectRate,type SavDirectTransfer} from "./sav-direct-price";
import type {SavDirectShare} from "./sav-direct-profit";

export function readSavDirectRates() {
  return withSystemClient(async c => {
    if (!(await c.query("select to_regclass('sav_direct_rate_catalog') as tbl")).rows[0].tbl) return [];
    return (await c.query<SavDirectRate>(`select starts_on::text as start, point, delivery_cents as "deliveryCents"
      from sav_direct_rate_catalog order by starts_on desc, delivery_cents, point`)).rows;
  });
}

export async function readSavDirectPricing() {
  const [rates,transfers]=await Promise.all([readSavDirectRates(),withSystemClient(async c=>{
    if(!(await c.query("select to_regclass('sav_warehouse_periods') as tbl")).rows[0].tbl)return [];
    // Delivery and pickup can fall in different periods.
    const {rows}=await c.query<{items:SavDirectTransfer[]}>(`select ledger->'directTransfers' as items
      from sav_warehouse_periods where ledger ? 'directTransfers'`);
    return rows.flatMap(r=>r.items);
  })]);
  return {rates,transfers};
}

// The source header may be the only destination. Otherwise reconcile all detail rows.
export async function savDirectPoints(c: PoolClient, ids: number[]) {
  if (!ids.length) return new Map<number,(string|null)[]>();
  const rows = (await c.query<{id:number; points:(string|null)[]}>(`
    with ord as (
      select o.order_id,coalesce(nullif(trim(l.location_code),''),nullif(trim(o.delivery_location),'')) as header
      from public.orders o left join public.locations l on l.location_id=o.delivery_location_id
      where o.order_id=any($1::bigint[]) and o.operation_mode='direct_delivery'
    ), points as (
      select order_id, header as point from ord where header is not null
      union all select d.order_id,case when d.delivery_location_id is null then o.header else l.location_code end
      from public.order_detail d join ord o using(order_id) left join public.locations l on l.location_id=d.delivery_location_id
    ) select order_id::int id,array_agg(distinct upper(trim(point))) as points from points group by order_id`,[ids])).rows;
  return new Map(rows.map(r => [r.id,r.points]));
}

export async function savDirectPostcodes(c:PoolClient, ids:number[]) {
  if(!ids.length)return new Map<number,string[]>();
  const {rows}=await c.query<{id:number;codes:string[]}>(`
    with destinations as (
      select order_id,delivery_location_id from public.orders where order_id=any($1::bigint[])
      union select order_id,delivery_location_id from public.order_detail where order_id=any($1::bigint[])
    )
    select d.order_id::int id,array_agg(distinct upper(trim(l.state)) || ' ' || left(trim(l.postal_code),5)) codes
    from destinations d join public.locations l on l.location_id=d.delivery_location_id
    where trim(l.state) ~ '^[a-zA-Z]{2}$' and trim(l.postal_code) ~ '^[0-9]{5}(-[0-9]{4})?$'
    group by d.order_id`,[ids]);
  return new Map(rows.map(r=>[r.id,directLocationKeys(r.codes)]));
}

export async function savDirectInputs(c:PoolClient, ids:number[]) {
  const points=await savDirectPoints(c,ids);
  const {bases,shares}=ids.length?await withSystemClient(async db=>{
    const tables=(await db.query(`select to_regclass('sav_direct_confirmed_bases') as bases,
      to_regclass('sav_direct_domestic_shares') as shares`)).rows[0];
    const bases=tables.bases?(await db.query<SavDirectBase>(`select order_id as "orderId",container,pickup::text,points,postcodes,
      rate_start::text as start,point,delivery_cents as "deliveryCents",fixed_cents as "fixedCents",total_cents as "totalCents",
      basis,transfer_row as "transferRow" from sav_direct_confirmed_bases where order_id=any($1::int[])`,[ids])).rows:[];
    const shares=tables.shares?(await db.query<SavDirectShare>(`select order_id as "orderId",container,pickup::text,
      invoice_id as "invoiceId",invoice,bill_cents as "billCents",share_cents as cents,source_sheet as sheet,source_row as "row",
      source_invoice as "sourceInvoice",zero_invoice_id as "zeroInvoiceId"
      from sav_direct_domestic_shares where order_id=any($1::int[])`,[ids])).rows:[];
    return {bases,shares};
  }):{bases:[],shares:[]};
  const byOrder=new Map(bases.map(b=>[b.orderId,b]));
  const byShare=new Map(shares.map(s=>[s.orderId,s]));
  const postcodes=await savDirectPostcodes(c,[...byOrder.keys()]);
  return (id:number)=>({points:points.get(id)??[],base:byOrder.get(id),postcodes:postcodes.get(id)??[],share:byShare.get(id)});
}
