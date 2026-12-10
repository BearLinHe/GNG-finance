import type {PoolClient} from "pg";
import {summarizeDestinations,type DestinationRow} from "./container-destination-mix";

// One row per cargo detail: reservations and repeated deliveries must not multiply the cargo.
export async function readDestinationMix(client:PoolClient,id:number){
  const {rows}=await client.query<DestinationRow>(`with cargo as (
    select d.id,d.volume,d.estimated_pallets,d.delivery_location_id,o.delivery_location_id as header_id,o.delivery_location,
      o.operation_mode='direct_delivery' and count(d.delivery_location_id) over ()=0
        and (o.delivery_location_id is not null or nullif(trim(o.delivery_location),'') is not null) as use_header
    from public.orders o left join public.order_detail d on d.order_id=o.order_id
    where o.order_id=$1 and o.operation_mode in ('unload','direct_delivery') and nullif(trim(o.order_number),'') is not null
      and lower(trim(coalesce(o.status,''))) not in ('archived','cancelled','canceled','void','voided','作废','已取消')
  ) select c.id is not null as detail,c.use_header as header,
    (case when c.use_header then c.header_id else c.delivery_location_id end)::text as "locationId",
    coalesce(nullif(trim(l.location_code),''),nullif(trim(l.name),''),case when c.use_header then c.delivery_location end) as label,
    l.location_type as "locationType",il.received,c.estimated_pallets::float8 as estimated,c.volume::float8 as volume
    from cargo c left join public.locations l on l.location_id=case when c.use_header then c.header_id else c.delivery_location_id end
    left join lateral (
      select case when count(*)=count(i.pallet_count) and min(i.pallet_count)>=0
        and bool_and(i.pallet_count>0 or coalesce(i.pallet_counts_verified,false))
        then sum(i.pallet_count)::float8 end as received
      from wms.inventory_lots i where i.order_detail_id=c.id
        and lower(trim(coalesce(i.status,''))) not in ('cancelled','canceled','已取消','void','voided','作废')
    ) il on true`,[id]);
  return rows.length?summarizeDestinations(rows):null;
}
