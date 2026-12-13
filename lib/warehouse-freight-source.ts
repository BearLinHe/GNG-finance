import type {PoolClient} from "pg";
import type {Appointment} from "./warehouse-freight-plan";

// A missed slot after departure is a charged rejection, not a cancelled load.
export function cancelledBeforeLoad(notes:string[],shipped:boolean,completed:boolean) {
  if(shipped||completed)return false;
  const text=notes.filter(Boolean).join("；").replace(/\s+/g,"");
  if(/疑似|可能|待确认|未确认|不确定|未取消|已装车|已提货|上一点|上一站|赶不上|来不及/.test(text))return false;
  return /取消(?:了)?[，,、；:：-]*(?:不装|未装|没装|不提|未提|没提)|(?:未装车|没装车|没提|未提货)(?:[，,、；:：-]*)(?:取消|改约)/.test(text);
}

type SourceRow=Appointment & {remarks:string[]; loaded:boolean; cancelled:boolean};
export async function readFreightAppointments(c:PoolClient, refs:string[],legacyDays:string[]=[]) {
  if(!refs.length&&!legacyDays.length)return [];
  // Fetch siblings even when finance only charged one stop. Aggregate one-to-many
  // shipment/status tables separately so they cannot multiply the pallet lines.
  const {rows}=await c.query<SourceRow>(`with requested as (
      select appointment_id from oms.delivery_appointments where trim(reference_number)=any($1::text[])
        or confirmed_start::date=any($2::date[])
    ), trips as (
      select distinct trip_group_id from tms.delivery_management join requested using(appointment_id)
      where nullif(trim(trip_group_id),'') is not null
    ), selected as (
      select appointment_id from requested union
      select appointment_id from tms.delivery_management join trips using(trip_group_id)
    )
    select a.appointment_id::text id,trim(a.reference_number) ref,a.delivery_method method,
      upper(trim(coalesce(l.location_code,l.name))) point,upper(concat_ws(' ',trim(l.state),left(trim(l.postal_code),5))) zip,
      a.enabled,a.rejected,a.total_pallets::int "headerPallets",coalesce(dm.completed,false) completed,
      a.confirmed_start::date::text as day,dm.trailer,dm.driver,
      dm.grp "tripId",dm.seq stop,dm.cancelled,
      dm.conflict,coalesce(ob.shipped,false) shipped,coalesce(ob.loaded,false) loaded,
      array[a.notes,to_jsonb(a)->>'warehouse_notes',a.rejection_reason,dm.note,ob.note] remarks,
      coalesce(detail.lines,'[]'::jsonb) as lines
    from selected join oms.delivery_appointments a using(appointment_id)
    left join public.locations l on l.location_id=a.location_id
    left join lateral (
      select min(trip_group_id) grp,min(trip_stop_order)::int seq,bool_or(status='completed') completed,
        min(trim(container_number)) trailer,
        case when count(distinct trim(container_number))=1 and count(distinct trim(to_jsonb(d)->>'driver_name'))=1
          then min(trim(to_jsonb(d)->>'driver_name')) end as driver,
        count(distinct (trip_group_id,trip_stop_order))>1 conflict,string_agg(notes,'；') note,
        bool_and(status in ('cancelled','canceled')) cancelled
      from tms.delivery_management d where appointment_id=a.appointment_id
    ) dm on true
    left join lateral (
      select bool_or(status='completed') shipped,bool_or(actual_load_time is not null) loaded,string_agg(notes,'；') note
      from wms.outbound_shipments where appointment_id=a.appointment_id
    ) ob on true
    left join lateral (
      select jsonb_agg(jsonb_build_object('id',o.order_id::int,'container',upper(trim(o.order_number)),
        'pallets',d.estimated_pallets,'mode',o.operation_mode,'pickup',o.pickup_date::date::text) order by d.id) lines
      from oms.appointment_detail_lines d left join public.order_detail od on od.id=d.order_detail_id
      left join public.orders o on o.order_id=od.order_id and lower(trim(coalesce(o.status,'')))
        not in ('archived','cancelled','canceled','void','voided','作废','已取消')
      where d.appointment_id=a.appointment_id
    ) detail on true order by a.appointment_id`,[refs,legacyDays]);
  return rows.map(({remarks,loaded,cancelled,...a})=>{
    // An explicit cancellation on both the original appointment and the empty outbound.
    const replaced=!a.lines.length && remarks[0]?.replace(/\s/g,"").includes("原"+a.ref+"取消")
      && /^取消了?$/.test(remarks[4]?.trim()??"");
    const emptyCancellation=cancelled&&!a.rejected&&a.headerPallets===0&&!a.lines.length;
    return {...a,zip:a.zip?.replace(/^([A-Z]{2}) (\d{4})$/,"$1 0$2"),cancelled,
      noLoad:cancelledBeforeLoad(replaced||emptyCancellation?[...remarks,"取消未装"]:remarks,loaded||!!a.shipped,a.completed)};
  });
}
