import type { PoolClient } from 'pg';
import type { FuelMileageContext, FuelMileageDay } from './oak-fuel';
import type { VehicleAmount } from './oak-vehicle-amounts';
import type { OakVehicle } from './oak-vehicles';
import { settlementWeek } from './oak-workflow';
import { withPayopsRead } from './payops-db';
import { postingExemption } from './payops-work';
import { matchedTripTrucks, truckKey } from './payops-trucks';
import { transportSite } from './transport-db';

type FuelTrip = {
  driverId: string; name: string; truck: string | null; workDate: string; miles: number | null;
  from?: string | null; to?: string | null;
};

export async function queryFuelDays(client: PoolClient, departmentId: string, from: string, to: string) {
  // Fuel follows actual trip dates, including empty and unpriced legs, not salary or posting dates.
  const { rows } = await client.query<FuelTrip>(`
    select d.id::text as "driverId", d.full_name as name, trim(t.truck_snapshot->>'truck_code') as truck,
      t.trip_date::text as "workDate", t.miles::float8 as miles,
      t.from_location_id::text as "from", t.to_location_id::text as "to"
    from pay.trips t join ops.drivers d on d.id=t.driver_id
    where d.department_id=$1 and t.trip_date between $2::date and $3::date
    order by t.trip_date,d.id,t.sort_order nulls last,t.id`, [departmentId, from, to]);
  return rows;
}

export function payopsFuelMileage(site: 'OAK' | 'SAV', vehicles: OakVehicle[], rows: FuelTrip[]) {
  const contexts: Record<string, FuelMileageContext> = Object.create(null);
  const trucks = new Map<string, string | null>();
  for (const v of vehicles) {
    if (!v.vehicleNumber) continue;
    const code = truckKey(v.vehicleNumber);
    trucks.set(code, trucks.has(code) ? null : v.id);
  }
  // A truck with no work sheet for an entire Saturday-Friday week has unknown miles,
  // not zero. Never guess a truck from the current driver's name after a handoff.
  const weeks = new Map<string, { dateFrom: string; dateTo: string; ids: Set<string>; missing: boolean }>();
  const matched = matchedTripTrucks(rows.map(row => ({ ...row, date: row.workDate })));
  const days = new Map<string, FuelMileageDay>();
  for (const [index, row] of rows.entries()) {
    if (postingExemption(site, row.name)) continue;
    const { start, end } = settlementWeek(row.workDate);
    const weekKey = row.driverId + ':' + start;
    const week = weeks.get(weekKey) ?? { dateFrom: start, dateTo: end, ids: new Set<string>(), missing: false };
    weeks.set(weekKey, week);
    const id = trucks.get(matched[index]);
    if (!id) { week.missing = true; continue; }
    week.ids.add(id);
    const context = contexts[id] ??= { days: [], coverage: [], gaps: [] };
    const dayKey = row.workDate + ':' + id;
    let day = days.get(dayKey);
    if (!day) {
      day = { workDate: row.workDate, miles: 0 };
      days.set(dayKey, day);
      context.days.push(day);
    }
    if (row.miles == null || !Number.isFinite(row.miles) || row.miles < 0) day.miles = null;
    else if (day.miles != null) {
      day.miles = Math.round((day.miles + row.miles) * 100) / 100;
      if (!row.truck?.trim()) day.matchedMiles = Math.round(((day.matchedMiles ?? 0) + row.miles) * 100) / 100;
    }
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
  // OAK's imported fuel ledger starts before its first PayOps work week.
  if (site === 'OAK') for (const context of Object.values(contexts)) context.mileageFrom = '2026-11-07';
  return Object.fromEntries(Object.entries(contexts).filter(([id]) => ids.has(id)));
}
