import { createHash } from 'node:crypto';
import { summarizeDriverTasks, type DriverTask } from './oak-driver-types';
import { matchesIncomeRule, normalizeIncomeText, normalizeIncomeWork, priceDriverDays, summarizeIncome, type IncomeReview, type IncomeRule, type IncomeSummary } from './oak-income';
import type { VehicleRange } from './oak-vehicle-accounting';
import type { OakVehicle } from './oak-vehicles';
import { payeeIdentity } from './oak-payee';

export type WorkLeg = {
  id: string; driverId: string; name: string; date: string; truck: string | null;
  operation: string; label: string | null; reference: string; from: string | null; to: string | null;
  miles: number; deferred: boolean; repeatedDelivery?: boolean;
};
export type WorkFreight = VehicleRange & { reference: string; point: string; row: number; cents: number };
export type WorkPrice = { id: string; sourceKey: string; version: number; amount: number | null; note: string };
export type WorkLine = Omit<WorkLeg, 'driverId' | 'name' | 'operation' | 'label' | 'repeatedDelivery'> & {
  activity: string; amount: number | null; status: 'priced' | 'pending' | 'included' | 'conflict' | 'exempt'; basis: string;
  sourceKey: string; priceVersion: number; manualNote?: string;
  freight?: WorkFreight;
};
export type DriverWork = {
  id: string; name: string; days: number; miles: number; trucks: string[];
  activities: {label: string; count: number}[]; lines: WorkLine[]; income: IncomeSummary;
  pricingKey: string; confirmedAt?: string; sourceChanged?: boolean; postingExempt?: string;
};
export type WorkPosting = { weekStart: string; snapshot: DriverWork; confirmedAt: string };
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

// A trip can be corrected in PayOps after its income has been reviewed in Finance.
export function workSourceKey(leg: WorkLeg) {
  return createHash('sha256').update(JSON.stringify([leg.id, leg.driverId, leg.date, leg.truck,
    leg.operation, leg.label, leg.reference, leg.from, leg.to, leg.miles])).digest('hex');
}

function matchDeliveryDestinations(tasks: DriverTask[], group: WorkLeg[], rules: IncomeRule[]) {
  const direct = new Set(tasks.filter(t => t.nature?.endsWith(' 直送'))
    .map(t => t.workDate + ':' + normalizeIncomeWork(t.nature)));
  const fallback = new Set<string>();
  for (const [i, task] of tasks.entries()) {
    const destination = normalizeIncomeText(task.toLocation);
    if (task.nature !== '送仓' || group[i].operation !== 'DEL' || !/^[A-Z]{2,4}\d{1,2}$/.test(destination)
      || rules.some(r => matchesIncomeRule(r, task, '送仓'))) continue;
    // Don't infer a second trip on top of a documented direct delivery that day.
    const label = destination + ' 直送';
    if (!rules.some(r => matchesIncomeRule(r, task, label)) || direct.has(task.workDate + ':' + destination)) continue;
    task.nature = label;
    fallback.add(group[i].id);
  }
  return fallback;
}

// These are payroll subjects, not truck filters: a substitute driver's work still counts.
const oakSplitPay = [
  { payroll:'韩涛', driver:'Jay D', names:['邓嘉毅JAYD','邓嘉毅','JAYD'] },
  { payroll:'0608', driver:'刘志豪', names:['刘志豪','LUKE刘志豪','刘志豪LUKE','LUKE'] },
];

const payrollSubject = (name: string) => normalizeIncomeText(payeeIdentity(name).payeeName || name);

function postingExemption(name: string, postedNames: Set<string>) {
  const subject = payrollSubject(name);
  for (const pair of oakSplitPay) {
    if (subject === pair.payroll) return '收入随 ' + pair.driver + ' 核算';
    // A closed week on the payroll copy keeps its original amounts and manual prices.
    if (pair.names.includes(subject) && postedNames.has(pair.payroll)) return pair.payroll + ' 本周已入账';
  }
}

// PayOps may give the driver and the owner separate IDs for the same work.
// Compare the full day (including returns without truck snapshots), not just a ZIP.
function mirroredR001Legs(drivers: Map<string, WorkLeg[]>, exempt: Map<string,string>) {
  const schedules = new Map<string, WorkLeg[][]>();
  for (const [id,group] of drivers) {
    if (exempt.has(id)) continue;
    const days = new Map<string, WorkLeg[]>();
    for (const leg of group) {
      const day = days.get(leg.date) ?? [];
      day.push(leg);
      days.set(leg.date, day);
    }
    for (const day of days.values()) {
      if (!day.some(l => l.truck && normalizeIncomeText(l.reference) === 'R001')) continue;
      const key = JSON.stringify(day.map(l => [l.date, l.truck, l.operation, normalizeIncomeText(l.reference),
        normalizeIncomeText(l.from), normalizeIncomeText(l.to), l.miles]));
      const copies = schedules.get(key) ?? [];
      copies.push(day);
      schedules.set(key, copies);
    }
  }
  const mirrored = new Set<string>();
  for (const copies of schedules.values()) {
    if (copies.length < 2) continue;
    const driversOnly = copies.filter(day => payeeIdentity(day[0].name).type === 'driver');
    for (const day of copies) {
      if (driversOnly.length === 1 && driversOnly[0] === day) continue;
      for (const leg of day) mirrored.add(leg.id);
    }
  }
  return mirrored;
}

// Only a confirmed snapshot, never this live calculation, enters the income ledger.
export function weeklyDriverWork(legs: WorkLeg[], site: 'OAK' | 'SAV', rules: IncomeRule[], fleet: OakVehicle[],
  freight: WorkFreight[] = [], prices: WorkPrice[] = [], {onlyDriverId,postedNames=[]}: {onlyDriverId?:string; postedNames?:string[]} = {}): DriverWork[] {
  const saved = new Map(prices.map(price => [price.id, price]));
  const drivers = new Map<string, WorkLeg[]>();
  const exempt = new Map<string,string>();
  const posted = new Set(postedNames.map(payrollSubject));
  const appointments = new Map<string, WorkLeg | null>();
  for (const leg of legs) {
    if (site === 'OAK' && !drivers.has(leg.driverId)) {
      const reason = postingExemption(leg.name, posted);
      if (reason) exempt.set(leg.driverId, reason);
    }
    const ref = leg.reference.trim();
    if (!exempt.has(leg.driverId) && leg.operation === 'DEL' && /^\d+$/.test(ref)) {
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
  const mirrored = site === 'OAK' ? mirroredR001Legs(drivers, exempt) : new Set<string>();
  const selected = [...drivers].filter(([id]) => onlyDriverId === undefined || id === onlyDriverId);
  return selected.map(([id, group]) => {
    const postingExempt = exempt.get(id);
    const tasks = group.map((leg, index): DriverTask => ({
      id: leg.id, importId: Number(id), sheetName: id, driverName: leg.name, section: 'PayOps', sourceRow: index + 1,
      workDate: leg.date, reference: leg.reference, payopsLeg:{ truck:leg.truck, operation:leg.operation },
      nature: activity(leg),
      fromLocation: leg.from, toLocation: leg.to, miles: leg.miles, notes: null, rawCells: {},
    }));
    const fallback = postingExempt ? new Set<string>() : matchDeliveryDestinations(tasks, group, rules);
    const keys = group.map(workSourceKey);
    const reviews: IncomeReview[] = [];
    group.forEach((leg, i) => {
      const price = saved.get(leg.id);
      if (price?.amount != null && price.sourceKey === keys[i]) {
        reviews.push({ taskId:leg.id, mode:'manual', workLabel:null, amount:price.amount, includedTaskId:null, note:price.note });
      }
    });
    const days = summarizeDriverTasks(tasks);
    const rated = postingExempt ? [] : priceDriverDays(days, rules, reviews, fleet, site).flatMap(d => d.tasks);
    for (const task of rated) {
      const income = task.income!;
      if (mirrored.has(task.id!) && normalizeIncomeText(task.reference) === 'R001' &&
        income.source === 'rule' && income.billingBasis === 'trip') {
        income.status = 'pending';
        income.amount = null;
        income.basis = '大华 R001 · 同车同日工单重复，待确认收入归属';
      }
    }
    const byId = new Map(rated.map(t => [t.id, t.income!]));
    const counts = new Map<string, number>();
    const lines = group.map((leg, i): WorkLine => {
      const price = saved.get(leg.id);
      const base = { id:leg.id, date:leg.date, truck:leg.truck, reference:leg.reference, from:leg.from, to:leg.to,
        sourceKey:keys[i], priceVersion:price?.version ?? 0, miles:leg.miles, deferred:leg.deferred };
      const income = byId.get(leg.id);
      const label = fallback.has(leg.id) ? '送仓' : income?.workLabel || activity(leg);
      counts.set(label, (counts.get(label) ?? 0) + 1);
      if (postingExempt) return {...base, activity:label, amount:null, status:'exempt', basis:postingExempt};
      if (!income) throw new Error('缺少工单计价结果');
      const stale = price?.amount != null && price.sourceKey !== keys[i];
      const reference = income.status === 'pending' && income.ruleId === null ? candidates.get(leg.id) : null;
      return { ...base,
        ...(income.review ? { manualNote:income.review.note } : {}),
        ...(reference ? {freight:reference} : {}),
        activity:label, amount:income.amount, status:income.status,
        basis:(stale ? '工单已变更，原手动价失效 · ' : '') + income.basis };
    });
    const pricingKey = createHash('sha256').update(JSON.stringify([site, group[0].name, lines.map(l =>
      [l.sourceKey, l.priceVersion, l.status, l.amount, l.basis])])).digest('hex');
    return { id, pricingKey, name:group[0].name, days:days.length, miles:group.reduce((n,leg)=>n+Math.round(leg.miles*100),0)/100,
      trucks:[...new Set(group.flatMap(leg => leg.truck ? [leg.truck] : []))],
      activities:Array.from(counts, ([label,count])=>({label,count})).sort((a,b)=>b.count-a.count),
      lines, ...(postingExempt ? {postingExempt} : {}), income:summarizeIncome(rated) };
  });
}

export function withPostedWork(live: DriverWork[], postings: WorkPosting[]) {
  const byDriver = new Map(live.map(d => [d.id, d]));
  for (const {snapshot, confirmedAt} of postings) {
    const current = byDriver.get(snapshot.id);
    const sourceChanged = !current || current.lines.length !== snapshot.lines.length ||
      current.lines.some((line, i) => line.sourceKey !== snapshot.lines[i].sourceKey);
    byDriver.set(snapshot.id, { ...snapshot, confirmedAt, sourceChanged });
  }
  return [...byDriver.values()];
}
