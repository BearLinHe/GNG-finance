import type {PoolClient} from "pg";
import {destinationMetrics,summarizeDestinations,type DispatchDetail,type MixSite} from "./container-destination-mix";

// OAK typically records delivery in TMS; SAV also confirms dispatch in WMS.
// Check each appointment once, without joining its many shipment/status records to the cargo.
const dispatchSql = `
  , selected as (
    select c.order_id, c.id, d.appointment_id, d.estimated_pallets, d.rejected_pallets
    from cargo c join oms.appointment_detail_lines d on d.order_detail_id=c.id
    union all
    select a.order_id, null, a.appointment_id, null, null
    from oms.delivery_appointments a
    where a.order_id=any($1::bigint[]) and a.delivery_method='直送'
      and not exists (select 1 from oms.appointment_detail_lines d where d.appointment_id=a.appointment_id)
  ), dispatched as (
    select s.order_id, s.id,
      sum(greatest(s.estimated_pallets - coalesce(s.rejected_pallets,0),0))::float8 as pallets
    from selected s join oms.delivery_appointments a using(appointment_id)
    where a.enabled is not false
      and lower(trim(coalesce(a.status,''))) not in ('cancelled','canceled','void','voided','取消','已取消','作废')
      and not exists (select 1 from tms.delivery_management m where m.appointment_id=a.appointment_id and m.status in ('cancelled','canceled'))
      and case
        when coalesce(a.rejected,false) or exists (select 1 from tms.delivery_management m where m.appointment_id=a.appointment_id and m.status='rejected')
          then exists (select 1 from oms.appointment_detail_lines d where d.appointment_id=a.appointment_id and d.rejected_pallets>0)
        else exists (select 1 from tms.delivery_management m where m.appointment_id=a.appointment_id and m.status='completed')
          or exists (select 1 from wms.outbound_shipments w where w.appointment_id=a.appointment_id and w.status='completed')
      end
    group by s.order_id,s.id
  )`;

// One row per cargo detail: reservations and repeated deliveries must not multiply the cargo.
async function readMixRows(client:PoolClient,ids:number[],includeDispatch=false){
  if (!ids.length) return [];
  const {rows}=await client.query<DispatchDetail & {orderId:number}>(`with cargo as (
    select o.order_id,d.id,d.volume,d.estimated_pallets,d.delivery_location_id,o.delivery_location_id as header_id,o.delivery_location,
      o.operation_mode='direct_delivery' as direct,o.status='delivered' or d.private_warehouse_delivery_completed is true as done,
      o.operation_mode='direct_delivery' and count(d.delivery_location_id) over (partition by o.order_id)=0
        and (o.delivery_location_id is not null or nullif(trim(o.delivery_location),'') is not null) as use_header
    from public.orders o left join public.order_detail d on d.order_id=o.order_id
    where o.order_id=any($1::bigint[]) and o.operation_mode in ('unload','direct_delivery') and nullif(trim(o.order_number),'') is not null
      and lower(trim(coalesce(o.status,''))) not in ('archived','cancelled','canceled','void','voided','作废','已取消')
  ) ${includeDispatch ? dispatchSql : ""}
    select c.order_id::int as "orderId", c.id is not null as detail,c.use_header as header,
    ${includeDispatch ? "coalesce(c.done,false) or whole.order_id is not null as completed,coalesce(sent.pallets,0) as dispatched," : "false as completed,0 as dispatched,"}
    (case when c.use_header then c.header_id else c.delivery_location_id end)::text as "locationId",
    coalesce(nullif(trim(l.location_code),''),nullif(trim(l.name),''),case when c.use_header then c.delivery_location end) as label,
    l.location_type as "locationType",il.received,c.estimated_pallets::float8 as estimated,c.volume::float8 as volume
    from cargo c left join public.locations l on l.location_id=case when c.use_header then c.header_id else c.delivery_location_id end
    ${includeDispatch ? `left join dispatched sent on sent.id=c.id
      left join dispatched whole on c.direct and whole.order_id=c.order_id and whole.id is null` : ""}
    left join lateral (
      select case when count(*)=count(i.pallet_count) and min(i.pallet_count)>=0
        and bool_and(i.pallet_count>0 or coalesce(i.pallet_counts_verified,false))
        then sum(i.pallet_count)::float8 end as received
      from wms.inventory_lots i where i.order_detail_id=c.id
        and lower(trim(coalesce(i.status,''))) not in ('cancelled','canceled','已取消','void','voided','作废')
    ) il on true`,[ids]);
  return rows;
}

export async function readDestinationMix(client:PoolClient,id:number,site:MixSite){
  const rows = await readMixRows(client,[id]);
  return rows.length ? summarizeDestinations(rows,site) : null;
}

export async function readDestinationMetrics(client:PoolClient,ids:number[],site:MixSite){
  const rows = await readMixRows(client,ids,true);
  const grouped = new Map<number,DispatchDetail[]>();
  for (const row of rows) {
    const group = grouped.get(row.orderId);
    if (group) group.push(row);
    else grouped.set(row.orderId,[row]);
  }
  return new Map(Array.from(grouped, ([id, details]) => [id, destinationMetrics(details,site)]));
}
