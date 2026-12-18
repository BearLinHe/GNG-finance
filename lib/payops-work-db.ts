import type { PoolClient } from 'pg';
import { readIncomeRules } from './oak-income-db';
import type { VehicleRange } from './oak-vehicle-accounting';
import type { OakVehicle } from './oak-vehicles';
import { PayopsError } from './payops-access';
import { withPayopsRead } from './payops-db';
import { weeklyDriverWork, type WorkFreight, type WorkLeg, type WorkReport } from './payops-work';
import { transportSite, withTransportClient } from './transport-db';
import { truck } from './warehouse-freight-plan';

async function freightReferences(client: PoolClient, site: 'OAK' | 'SAV', range: VehicleRange, legs: WorkLeg[]) {
  const refs = legs.filter(l=>l.operation === 'DEL' && !l.repeatedDelivery).map(l=>l.reference.trim()).filter(v=>/^\d+$/.test(v));
  if (!refs.length) return [];
  const periods = site === 'SAV' ? `
    select start_day, end_day, ledger->'freight'->$3::text->'byOrder' as allocations
    from public.sav_warehouse_periods where confirmed and start_day <= $2 and end_day >= $1` : `
    select period_start as start_day, period_end as end_day, by_order as allocations
    from public.warehouse_freight_actuals where account_code=$3 and period_start <= $2 and period_end >= $1`;
  // Reassemble a single posted freight row from its per-container cent allocations.
  // Multi-stop allocations are spread across several references and cannot be used here.
  const result = await client.query<WorkFreight>(`
    with periods as (${periods})
    select p.start_day::text as "dateFrom", p.end_day::text as "dateTo", l->>'ref' as reference,
      l->>'point' as point, (l->>'row')::int as row, sum((l->>'cents')::bigint)::float8 as cents
    from periods p cross join lateral jsonb_each(p.allocations) a
      cross join lateral jsonb_array_elements(a.value) l
    where l->>'ref'=any($4::text[])
    group by 1,2,3,4,5
    having bool_and(coalesce(l->>'basis','') like '排车板数 %') and (l->>'row')::int > 0`,
    [range.dateFrom,range.dateTo,truck,refs]);
  return result.rows;
}

export async function readPayopsWork(request: Request, start: string | null): Promise<WorkReport> {
  const site = transportSite();
  const {periods, period, legs} = await withPayopsRead(site, request, start, async (client, dept) => {
    // Saturday through Friday, based on actual work even if payroll was moved to another week.
    const {rows: periods} = await client.query<VehicleRange>(`
      select week_start::text as "dateFrom", (week_start + 6)::text as "dateTo" from (
        select distinct t.trip_date - ((extract(dow from t.trip_date)::int+1)%7) as week_start
        from pay.trips t join ops.drivers d on d.id=t.driver_id
        where d.department_id=$1
      ) weeks order by week_start desc`, [dept.id]);
    const period = start ? periods.find(p => p.dateFrom === start) : periods[0];
    if (!period && start) throw new PayopsError('该部门没有所选工作周的工单', 404);
    if (!period) return {periods, period:null, legs:[]};
    const {rows: legs} = await client.query<WorkLeg>(`
      with repeated as (
        select trim(r.load_no) as ref from pay.trips r join ops.drivers rd on rd.id=r.driver_id
        where rd.department_id=$1 and r.operation='DEL' and trim(r.load_no) ~ '^[0-9]+$'
        group by trim(r.load_no) having count(*)>1
      )
      select t.id::text, t.driver_id::text as "driverId", d.full_name as name,
        t.trip_date::text as date, t.truck_snapshot->>'truck_code' as truck,
        t.operation, op.label, t.load_no as reference, f.code as "from", dest.code as "to",
        repeated.ref is not null as "repeatedDelivery",
        t.miles::float8 as miles, t.settle_date is not null and t.settle_date <> $2::date as deferred
      from pay.trips t join ops.drivers d on d.id=t.driver_id
      left join ops.locations f on f.id=t.from_location_id
      left join ops.locations dest on dest.id=t.to_location_id
      left join ops.operation_types op on op.code=t.operation
      left join repeated on repeated.ref=trim(t.load_no)
      where d.department_id=$1 and t.trip_date between $2::date and $3::date
      order by d.full_name, t.driver_id, t.trip_date, t.sort_order nulls last, t.id`,
      [dept.id, period.dateFrom, period.dateTo]);
    return {periods, period, legs};
  });
  if (!period) return { periods, period, drivers:[], hasStandards:false };
  const {rules, fleet, freight} = await withTransportClient(async client => ({
    rules: await readIncomeRules(client),
    freight: await freightReferences(client,site,period,legs),
    fleet: (await client.query<OakVehicle>(`
      select id, vehicle_number as "vehicleNumber", driver_name as "driverName", aliases, version from oak_vehicles`)).rows
  }), 'begin isolation level repeatable read read only', {initOak:false});
  const hasStandards = rules.some(r => r.active && (!r.validFrom || r.validFrom <= period.dateTo)
    && (!r.validTo || r.validTo >= period.dateFrom));
  return {periods, period, drivers:weeklyDriverWork(legs, site, rules, fleet, freight), hasStandards};
}
