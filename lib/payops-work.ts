import { summarizeDriverTasks, type DriverTask } from './oak-driver-types';
import { normalizeIncomeText, priceDriverDays, summarizeIncome, type IncomeRule, type IncomeSummary } from './oak-income';
import type { VehicleRange } from './oak-vehicle-accounting';
import type { OakVehicle } from './oak-vehicles';

export type WorkLeg = {
  id: string; driverId: string; name: string; date: string; truck: string | null;
  operation: string; label: string | null; reference: string; from: string | null; to: string | null;
  miles: number; deferred: boolean; repeatedDelivery?: boolean;
};
export type WorkFreight = VehicleRange & { reference: string; point: string; row: number; cents: number };
export type WorkLine = Omit<WorkLeg, 'driverId' | 'name' | 'operation' | 'label' | 'repeatedDelivery'> & {
  activity: string; amount: number | null; status: 'priced' | 'pending' | 'included' | 'conflict'; basis: string;
  freight?: WorkFreight;
};
export type DriverWork = {
  id: string; name: string; days: number; miles: number; trucks: string[];
  activities: {label: string; count: number}[]; lines: WorkLine[]; income: IncomeSummary;
};
export type WorkReport = {
  periods: VehicleRange[]; period: VehicleRange | null; drivers: DriverWork[]; hasStandards: boolean;
};

const operations = new Map([
  ['CNTRPU', '提柜'], ['CNTRDEL', '还柜'], ['PU', '提货'], ['DEL', '送仓'],
  ['BOBTAIL', '空车'], ['EMPTY', '带空柜'], ['CHASSIS', '带车架'],
]);

function activity(leg: WorkLeg) {
  const container = /^[A-Z]{4}\d{7}$/.test(normalizeIncomeText(leg.reference));
  // A warehouse on an appointment is not evidence of a direct container delivery.
  if (leg.to && ((leg.operation === 'DEL' && container) || leg.label === '直送')) return leg.to + ' 直送';
  return operations.get(leg.operation) || leg.label || leg.operation;
}

// A work sheet is a separate estimate. It must not be added to the Excel task ledger.
export function weeklyDriverWork(legs: WorkLeg[], site: 'OAK' | 'SAV', rules: IncomeRule[], fleet: OakVehicle[],
  freight: WorkFreight[] = []): DriverWork[] {
  const drivers = new Map<string, WorkLeg[]>();
  const appointments = new Map<string, WorkLeg | null>();
  for (const leg of legs) {
    const ref = leg.reference.trim();
    if (leg.operation === 'DEL' && /^\d+$/.test(ref)) {
      appointments.set(ref, leg.repeatedDelivery || appointments.has(ref) ? null : leg);
    }
    const group = drivers.get(leg.driverId);
    if (group) group.push(leg);
    else drivers.set(leg.driverId, [leg]);
  }
  const candidates = new Map<string, WorkFreight | null>();
  for (const item of freight) {
    const leg = appointments.get(item.reference);
    if (!leg || leg.date < item.dateFrom || leg.date > item.dateTo) continue;
    const match = item.point && normalizeIncomeText(leg.to) === normalizeIncomeText(item.point);
    candidates.set(leg.id, match && !candidates.has(leg.id) ? item : null);
  }
  return Array.from(drivers, ([id, group]) => {
    const tasks = group.map((leg, index): DriverTask => ({
      id: leg.id, importId: Number(id), sheetName: id, driverName: leg.name, section: 'PayOps', sourceRow: index + 1,
      workDate: leg.date, reference: leg.reference,
      nature: site === 'OAK' && normalizeIncomeText(leg.reference) === 'R001' ? null : activity(leg),
      fromLocation: leg.from, toLocation: leg.to, miles: leg.miles, notes: null, rawCells: {},
    }));
    const days = priceDriverDays(summarizeDriverTasks(tasks), rules, [], fleet, site);
    const rated = days.flatMap(d => d.tasks);
    const byId = new Map(rated.map(t => [t.id, t.income!]));
    const counts = new Map<string, number>();
    const lines = group.map(leg => {
      const income = byId.get(leg.id)!;
      const label = income.workLabel || activity(leg);
      counts.set(label, (counts.get(label) ?? 0) + 1);
      const reference = income.status === 'pending' && income.ruleId === null ? candidates.get(leg.id) : null;
      return { id:leg.id, date:leg.date, truck:leg.truck, reference:leg.reference, from:leg.from, to:leg.to,
        ...(reference ? {freight:reference} : {}),
        miles:leg.miles, deferred:leg.deferred, activity:label, amount:income.amount, status:income.status, basis:income.basis };
    });
    return { id, name:group[0].name, days:days.length, miles:group.reduce((n,leg)=>n+Math.round(leg.miles*100),0)/100,
      trucks:[...new Set(group.flatMap(leg => leg.truck ? [leg.truck] : []))],
      activities:Array.from(counts, ([label,count])=>({label,count})).sort((a,b)=>b.count-a.count),
      lines, income:summarizeIncome(rated) };
  });
}
