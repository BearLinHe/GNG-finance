import type { PoolClient } from 'pg';
import type { FuelMileageContext } from './oak-fuel';
import type { VehicleAmount } from './oak-vehicle-amounts';
import type { OakVehicle } from './oak-vehicles';
import { settlementWeek } from './oak-workflow';
import { withPayopsRead } from './payops-db';
import { postingExemption } from './payops-work';
import { transportSite } from './transport-db';

type TruckDay = {
  driverId: string; name: string; truck: string | null; workDate: string; miles: number | null;
};

export async function queryFuelDays(client: PoolClient, departmentId: string, from: string, to: string) {
  // Fuel follows actual trip dates, including empty and unpriced legs, not salary or posting dates.
  const { rows } = await client.query<TruckDay>(`
    select d.id::text as "driverId", d.full_name as name, trim(t.truck_snapshot->>'truck_code') as truck,
      t.trip_date::text as "workDate",
      case when bool_or(t.miles is null or t.miles < 0) then null
           else sum(t.miles)::float8 end as miles
    from pay.trips t join ops.drivers d on d.id=t.driver_id
    where d.department_id=$1 and t.trip_date between $2::date and $3::date
    group by d.id,d.full_name,trim(t.truck_snapshot->>'truck_code'),t.trip_date
    order by t.trip_date,d.id,truck`, [departmentId, from, to]);
  return rows;
}

export function payopsFuelMileage(site: 'OAK' | 'SAV', vehicles: OakVehicle[], rows: TruckDay[]) {
  const contexts: Record<string, FuelMileageContext> = Object.create(null);
  const key = (truck: string) => truck.trim().toUpperCase().replace(/^0+(?=\d+$)/, '');
  const trucks = new Map<string, string | null>();
  for (const v of vehicles) {
    if (!v.vehicleNumber) continue;
    const code = key(v.vehicleNumber);
    trucks.set(code, trucks.has(code) ? null : v.id);
  }
  // A truck with no work sheet for an entire Saturday-Friday week has unknown miles,
  // not zero. Never guess a truck from the current driver's name after a handoff.
  const weeks = new Map<string, { dateFrom: string; dateTo: string; ids: Set<string>; missing: boolean }>();
  for (const row of rows) {
    if (postingExemption(site, row.name)) continue;
    const { start, end } = settlementWeek(row.workDate);
    const weekKey = row.driverId + ':' + start;
    const week = weeks.get(weekKey) ?? { dateFrom: start, dateTo: end, ids: new Set<string>(), missing: false };
    weeks.set(weekKey, week);
    const id = row.truck && trucks.get(key(row.truck));
    if (!id) { week.missing = true; continue; }
    week.ids.add(id);
    const context = contexts[id] ??= { days: [], coverage: [], gaps: [] };
    context.days.push({workDate: row.workDate, miles: Number.isFinite(row.miles) ? row.miles : null});
  }
  for (const {dateFrom, dateTo, ids, missing} of weeks.values()) {
    for (const id of ids) {
      contexts[id].coverage.push({dateFrom, dateTo});
      if (missing) contexts[id].gaps.push({dateFrom, dateTo, reason:'PayOps 工作周有未匹配车号的工单'});
    }
  }
  return contexts;
}

export async function readFuelMileage(vehicles: OakVehicle[], records: VehicleAmount[]): Promise<Record<string, FuelMileageContext>> {
  const fuel = records.filter(record => record.category === 'fuel');
  if (!fuel.length) return {};
  // Inspect the same complete work weeks even when a filter removes adjacent bills.
  const from = settlementWeek(fuel.map(r => r.dateFrom).sort()[0]).start;
  const to = settlementWeek(fuel.map(r => r.dateTo).sort().at(-1)!).end;
  const site = transportSite();
  const ids = new Set(fuel.map(r => r.vehicleId));
  const rows = await withPayopsRead(site, null, (client, dept) => queryFuelDays(client, dept.id, from, to))
    .catch(() => null);
  if (!rows) {
    return Object.fromEntries([...ids].map(id => [id, {days:[], coverage:[], gaps:[
      {dateFrom:from, dateTo:to, reason:'PayOps 里程暂时无法读取'}
    ]}]));
  }
  const contexts = payopsFuelMileage(site, vehicles, rows);
  return Object.fromEntries(Object.entries(contexts).filter(([id]) => ids.has(id)));
}
