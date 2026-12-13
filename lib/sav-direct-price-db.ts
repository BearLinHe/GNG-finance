import type {PoolClient} from "pg";
import {withSystemClient} from "./system-db";
import type {SavDirectRate,SavDirectTransfer} from "./sav-direct-price";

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
