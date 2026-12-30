import type { DriverTimeline } from './oak-driver-accounting';
import type { OakVehicle } from './oak-vehicles';

export const truckKey = (number: string | null) =>
  (number ?? '').trim().toUpperCase().replace(/^0+(?=\d+$)/, '');

type Route = {
  driverId?: string;
  date: string;
  truck: string | null;
  from?: string | null;
  to?: string | null;
};

function connects(left: Route, right: Route) {
  const stop = left.to?.trim().toUpperCase();
  return left.driverId === right.driverId && left.date === right.date &&
    !!stop && stop === right.from?.trim().toUpperCase();
}

// Input follows PayOps trip order. Only bridge a continuous run bounded by
// two explicit, identical truck numbers. Leave original snapshots untouched.
export function matchedTripTrucks(routes: Route[]) {
  const trucks = routes.map(route => truckKey(route.truck));
  for (let i = 0; i < routes.length; i++) {
    if (trucks[i]) continue;
    const start = i;
    let continuous = start > 0;
    while (i < routes.length && !trucks[i]) {
      continuous = continuous && connects(routes[i - 1], routes[i]);
      i++;
    }
    if (continuous && i < routes.length && trucks[start - 1] === trucks[i] && connects(routes[i - 1], routes[i])) {
      trucks.fill(trucks[i], start, i);
    }
  }
  return trucks;
}

export type TruckMatch = { truck: string; issue?: string; candidates?: string[] };

// Match the original PayOps driver-day, not a week or a filtered vehicle list.
// Never let a guessed number become evidence for a second match.
export function oakTripTrucks(routes: (Route & {driverId: string})[], vehicles: OakVehicle[],
  timelines: DriverTimeline[], driverIds: Map<string, string>): TruckMatch[] {
  const keys = new Map(Array.from(driverIds, ([key, id]) => [id, key]));
  const numbers = new Map(vehicles.map(v => [v.id, truckKey(v.vehicleNumber)]));
  const registered = new Map<string, number>();
  for (const n of numbers.values()) if (n) registered.set(n, (registered.get(n) ?? 0) + 1);
  const days = new Map<string, Set<string>>();
  const drivers = new Map<string, Set<string>>();
  for (const {driverId, date, truck} of routes) {
    const n = truckKey(truck);
    if (!n) continue;
    const day = date + ':' + driverId, vehicleDay = date + ':' + n;
    if (!days.has(day)) days.set(day, new Set());
    if (!drivers.has(vehicleDay)) drivers.set(vehicleDay, new Set());
    days.get(day)!.add(n);
    drivers.get(vehicleDay)!.add(driverId);
  }

  const missing = new Map<string, TruckMatch>();
  function resolve(driverId: string, date: string, day: string): TruckMatch {
    const key = keys.get(driverId);
    const explicit = days.get(day);
    const active = timelines.flatMap(t => t.uses.filter(u =>
      (!u.dateFrom || u.dateFrom <= date) && (!u.dateTo || u.dateTo >= date)
    ).map(u => ({key: t.driverKey, truck: numbers.get(u.vehicleId)})));
    const assigned = active.filter(a => a.key === key);
    const candidates = [...new Set([...(explicit ?? []), ...assigned.map(a => a.truck ?? '')].filter(Boolean))];
    const pending = (issue: string): TruckMatch => ({truck: '', candidates, issue});
    if (explicit && explicit.size > 1) return pending('当天有多个工单车号');
    if (assigned.length > 1) return pending('换车记录日期重叠');
    if (assigned.length && (!assigned[0].truck || candidates.length > 1)) return pending('工单车号与换车记录不符');
    const [truck] = candidates;
    if (!truck) return pending('全天无车号，未找到有效换车记录');
    if (registered.get(truck) !== 1) return pending('车号未登记或重复');
    if (active.some(a => a.truck === truck && a.key !== key) ||
        [...(drivers.get(date + ':' + truck) ?? [])].some(id => id !== driverId)) {
      return pending('同车当天还有其他司机');
    }
    return {truck};
  }
  return routes.map(({driverId, date, truck}) => {
    const n = truckKey(truck);
    if (n) return {truck: n};
    const day = date + ':' + driverId;
    if (!missing.has(day)) missing.set(day, resolve(driverId, date, day));
    return missing.get(day)!;
  });
}
