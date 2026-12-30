import type { DriverTask } from './oak-driver-types';
import { allocateFuelAmount, fuelBasis, type FuelMileageContext } from './oak-fuel';
import { summarizeIncome } from './oak-income';
import { incomeActivityGaps, type IncomeActivitySource } from './oak-income-coverage';
import { taskPayeeType } from './oak-payee';
import type { ProfitSettlement } from './oak-period-profit';
import { allocateVehicleAmount, maintenanceReviewIssue, type VehicleAmount } from './oak-vehicle-amounts';
import type { RepairFeedStatus } from './oak-repair';
import type { VehicleRange } from './oak-vehicle-accounting';
import { oakVehicleSeeds, vehicleSubjectKey, type OakVehicle } from './oak-vehicles';
import { workflowDate } from './oak-workflow';
import { payopsEligible, type PayopsStatement } from './payops';
import type { DriverWork, WorkLeg, WorkPosting } from './payops-work';
import { matchedTripTrucks, oakTripTrucks, truckKey } from './payops-trucks';

export const davidDriverKey = 'davidgao';
export const davidTrialRange = { dateFrom: '2026-08-01', dateTo: '2026-10-25' };
export type DriverUse = { dateFrom: string | null; dateTo: string | null; vehicleId: string };
export type DriverTimeline = { driverKey: string; version: number; uses: DriverUse[] };
export type DriverChoice = { key: string; name: string };
export type DriverUsePeriod = VehicleRange & { vehicleId: string | null; shared?: boolean; fromWork?: boolean };
type Source = VehicleRange & { amount: number; label: string; vehicleId?: string; estimateReason?: string };
type Line = { amount: number | null; subtotal: number | null; pending: string[]; sources: Source[]; estimated?: boolean; note?: string };
export type DriverProfit = { income: Line; labor: Line; fuel: Line; insurance: Line; maintenance: Line; other?: Line; net: number | null; periods: DriverUsePeriod[] };
export type DriverAccountingResponse = {
  range: VehicleRange; periods: VehicleRange[]; drivers: DriverChoice[];
  vehicles: Pick<OakVehicle, 'id' | 'vehicleNumber'>[]; timeline: DriverTimeline; profit: DriverProfit;
  activeWork: boolean; archivedWork: boolean; weekWork: DriverWork | null;
};

export function driverDirectory(vehicles: OakVehicle[], names: string[], site: "OAK" | "SAV" = "OAK") {
  const aliases = new Map<string, Set<string>>();
  const profiles = new Map<string, DriverChoice>();
  const subjectKey = (name: string) => {
    const key = vehicleSubjectKey(name);
    return site === 'OAK' && key === 'david高' ? davidDriverKey : key;
  };
  for (const vehicle of site === 'OAK' ? [...oakVehicleSeeds, ...vehicles] : vehicles) {
    const key = subjectKey(vehicle.driverName);
    if (!key) continue;
    if (!profiles.has(key)) profiles.set(key, { key, name: vehicle.driverName });
    for (const name of [vehicle.driverName, ...vehicle.aliases]) {
      const alias = subjectKey(name);
      if (!aliases.has(alias)) aliases.set(alias, new Set());
      aliases.get(alias)!.add(key);
    }
  }
  const keyFor = (name: string) => {
    const key = subjectKey(name);
    if (!key || /^\d+$/.test(key)) return null;
    const candidates = aliases.get(key);
    if (!candidates) return key;
    return candidates.size === 1 ? [...candidates][0] : profiles.has(key) ? key : null;
  };
  for (const name of names) {
    const key = keyFor(name);
    if (key && !profiles.has(key)) profiles.set(key, { key, name });
  }
  return { keyFor, drivers: [...profiles.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) };
}

export function payopsDriverDirectory(vehicles: OakVehicle[], roster: Pick<PayopsStatement, 'driverId' | 'name'>[], site: 'OAK' | 'SAV', working = new Set<string>()) {
  // Old names may identify a ledger entry, never membership in a department.
  const history = driverDirectory(vehicles, [], site);
  const keyFor = (name: string) => {
    const key = history.keyFor(name);
    return key?.startsWith('payops:') ? null : key;
  };
  const matches = roster.map(driver => ({ ...driver, key: keyFor(driver.name) }));
  const keys = new Map<string, number>();
  const names = new Map<string, number>();
  for (const { key, name } of matches) {
    if (key) keys.set(key, (keys.get(key) ?? 0) + 1);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  // Numeric names and aliases shared by multiple people cannot own name-only Excel history.
  const driverIds = new Map<string, string>();
  const drivers = matches.map(({ driverId, name, key }) => {
    const driverKey = key && keys.get(key) === 1 ? key : `payops:${driverId}`;
    driverIds.set(driverKey, driverId);
    return { key: driverKey, name: names.get(name) === 1 ? name : `${name} (#${driverId})` };
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const defaultKey = drivers.find(d => working.has(driverIds.get(d.key)!))?.key ?? drivers[0]?.key ?? '';
  return { keyFor, drivers, driverIds, defaultKey };
}

export function davidTimeline(vehicles: OakVehicle[]): DriverTimeline {
  const dates = [davidTrialRange.dateFrom, '2026-09-01', '2026-10-20'];
  const ends = ['2026-08-31', '2026-10-19', null];
  return { driverKey: davidDriverKey, version: 0, uses: ['2109', '77', '3033'].flatMap((number, index) => {
    const vehicle = vehicles.find(item => item.vehicleNumber === number);
    return vehicle ? [{ dateFrom: dates[index], dateTo: ends[index], vehicleId: vehicle.id }] : [];
  }) };
}

export function effectiveDriverTimelines(saved: DriverTimeline[], vehicles: OakVehicle[]): DriverTimeline[] {
  const timelines = [...saved];
  if (!saved.some(t => t.driverKey === davidDriverKey)) timelines.push(davidTimeline(vehicles));
  // Confirmed fixed assignment; do not infer historical use from other current roster names.
  const truck = vehicles.find(v => v.vehicleNumber === '877');
  if (truck && !saved.some(t => t.driverKey === '张晓澄')) {
    timelines.push({ driverKey: '张晓澄', version: 0, uses: [{ vehicleId: truck.id, dateFrom: null, dateTo: null }] });
  }
  return timelines;
}

const nextDay = (date: string) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
const overlap = (a: VehicleRange, b: VehicleRange): VehicleRange | null => {
  const dateFrom = a.dateFrom > b.dateFrom ? a.dateFrom : b.dateFrom;
  const dateTo = a.dateTo < b.dateTo ? a.dateTo : b.dateTo;
  return dateTo >= dateFrom ? { dateFrom, dateTo } : null;
};
const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + Math.round(amount * 100), 0) / 100;
const inRange = (date: string, range: VehicleRange) => date >= range.dateFrom && date <= range.dateTo;
const contains = (outer: VehicleRange, inner: VehicleRange) => inRange(inner.dateFrom, outer) && inRange(inner.dateTo, outer);
const useRange = (use: DriverUse): VehicleRange => ({ dateFrom: use.dateFrom ?? '0001-01-01', dateTo: use.dateTo ?? '9999-12-31' });

export function validateDriverUses(value: unknown, vehicles: OakVehicle[]): DriverUse[] {
  if (!Array.isArray(value) || value.length > 60) throw new Error('最多保存 60 条用车记录');
  const uses = value.map(use => {
    if (!use || typeof use !== 'object' || typeof use.vehicleId !== 'string' || !vehicles.some(item => item.vehicleNumber && item.id === use.vehicleId)) throw new Error('请选择有效车号');
    const dateFrom = use.dateFrom === null ? null : workflowDate(use.dateFrom);
    const dateTo = use.dateTo === null ? null : workflowDate(use.dateTo);
    if (dateFrom !== null && dateTo !== null && dateTo < dateFrom) throw new Error('结束日期不能早于开始日期');
    return { dateFrom, dateTo, vehicleId: use.vehicleId as string };
  }).sort((a, b) => (a.dateFrom ?? '').localeCompare(b.dateFrom ?? ''));
  if (uses.some((use, i) => i && overlap(useRange(use), useRange(uses[i - 1])))) throw new Error('同一司机的用车日期不能重叠，换车前请先填写上一辆车的结束日期');
  return uses;
}

function sharedUse(use: DriverUse, other: DriverUse[]) {
  return other.find(item => item.vehicleId === use.vehicleId && overlap(useRange(use), useRange(item)));
}

export function hasSharedUse(uses: DriverUse[], other: DriverUse[]) {
  return uses.some(use => sharedUse(use, other));
}

// A single truck evidenced by the whole posted week can estimate that week only.
// Never persist this as a fixed assignment or overwrite a manual release.
export function postedWeekUses(range: VehicleRange, vehicles: OakVehicle[], timelines: DriverTimeline[],
  driverIds: Map<string, string>, postings: WorkPosting[], legs: WorkLeg[], site: 'OAK' | 'SAV' = 'OAK') {
  const result = new Map<string,DriverUse>();
  if (Date.parse(range.dateTo) - Date.parse(range.dateFrom) !== 6 * 86400000) return result;
  const keys = new Map([...driverIds].map(([key,id]) => [id,key]));
  const trucks = new Map<string, Set<string>>();
  const drivers = new Map<string, Set<string>>();
  function record(id: string, truck: string) {
    if (!trucks.has(id)) trucks.set(id, new Set());
    if (!drivers.has(truck)) drivers.set(truck, new Set());
    trucks.get(id)!.add(truck);
    drivers.get(truck)!.add(id);
  }
  const week = postings.filter(p => p.weekStart === range.dateFrom && p.snapshot.lines.length);
  // A live correction must not silently fill a different day's posted snapshot.
  const posted = week.flatMap(({snapshot}) => snapshot.lines.map(line => ({...line, driverId:snapshot.id})));
  for (const routes of [posted, legs]) {
    const matches = site === 'OAK' ? oakTripTrucks(routes, vehicles, timelines, driverIds).map(m => m.truck)
      : matchedTripTrucks(routes);
    matches.forEach((truck, index) => record(routes[index].driverId, truck));
  }
  for (const {snapshot} of week) {
    const key = keys.get(snapshot.id);
    if (!key || timelines.some(t => t.driverKey === key)) continue;
    const numbers = trucks.get(snapshot.id)!;
    const [number] = numbers;
    if (numbers.size !== 1 || !number || drivers.get(number)?.size !== 1) continue;
    const matches = vehicles.filter(v => truckKey(v.vehicleNumber) === number);
    if (matches.length !== 1) continue;
    const use = { ...range, vehicleId: matches[0].id };
    if (!timelines.some(t => sharedUse(use, t.uses))) result.set(key, use);
  }
  return result;
}

export type DriverHandoff = {
  driverKey: string; version: number; vehicleId: string; dateFrom: string | null; takeover: string;
};

export class DriverHandoffRequired extends Error {
  constructor(readonly conflicts: DriverHandoff[]) {
    super('原司机已不在本部门在用名单，请确认最后用车日');
  }
}

// Only an earlier, open assignment outside the current roster may be closed here.
// Derive every affected row again under the timeline lock, never from the submitted IDs.
export function planDriverHandoffs(next: DriverTimeline, timelines: DriverTimeline[], drivers: DriverChoice[], input: unknown) {
  const conflicts: DriverHandoff[] = [];
  for (const prior of timelines) {
    if (prior.driverKey === next.driverKey) continue;
    for (const use of prior.uses) {
      const incoming = sharedUse(use, next.uses);
      if (!incoming) continue;
      const active = drivers.find(d => d.key === prior.driverKey);
      if (active || use.dateTo || !incoming.dateFrom || (use.dateFrom && use.dateFrom >= incoming.dateFrom)) {
        throw new Error(`同一辆车的用车日期与 ${active?.name ?? prior.driverKey} 重叠（${use.dateFrom ?? '原始用车'} 至 ${use.dateTo ?? '未结束'}）`);
      }
      conflicts.push({driverKey:prior.driverKey, version:prior.version, vehicleId:use.vehicleId, dateFrom:use.dateFrom, takeover:incoming.dateFrom});
    }
  }
  if (input === undefined && conflicts.length) throw new DriverHandoffRequired(conflicts);
  const changes = input === undefined ? [] : input;
  const stale = '用车记录已变化，请关闭后重新加载';
  if (!Array.isArray(changes) || changes.length !== conflicts.length) throw new Error(stale);
  return conflicts.map(c => {
    const change = changes.find(item => item?.driverKey === c.driverKey && item.version === c.version &&
      item.vehicleId === c.vehicleId && item.dateFrom === c.dateFrom && item.takeover === c.takeover);
    if (!change) throw new Error(stale);
    const end = workflowDate(change.dateTo);
    if ((c.dateFrom && end < c.dateFrom) || end >= c.takeover) throw new Error('原司机最后用车日不能早于用车开始，且必须在接车日前');
    const before = timelines.find(t => t.driverKey === c.driverKey)!;
    const uses = before.uses.map(u => u.vehicleId === c.vehicleId && u.dateTo === null ? {...u,dateTo:end} : u);
    if (hasSharedUse(uses, next.uses)) throw new Error(stale);
    return {before, after:{driverKey:c.driverKey,version:c.version+1,uses}};
  });
}

function vehicleOwners(vehicleId: string, range: VehicleRange, timelines: DriverTimeline[]) {
  const entries = timelines.flatMap(timeline => timeline.uses.flatMap(use => {
    const days = use.vehicleId === vehicleId && overlap(useRange(use), range);
    return days ? [{ driverKey: timeline.driverKey, ...days }] : [];
  }));
  return entries.sort((a, b) => a.dateFrom.localeCompare(b.dateFrom));
}

function covers(ranges: VehicleRange[], window: VehicleRange) {
  let cursor = window.dateFrom;
  for (const range of [...ranges].sort((a, b) => a.dateFrom.localeCompare(b.dateFrom))) {
    if (range.dateFrom > cursor) break;
    if (range.dateTo >= window.dateTo) return true;
    if (range.dateTo >= cursor) cursor = nextDay(range.dateTo);
  }
  return false;
}

function usePeriods(timeline: DriverTimeline, range: VehicleRange, timelines: DriverTimeline[]): DriverUsePeriod[] {
  const assigned = timeline.uses.flatMap(use => {
    const dates = overlap(useRange(use), range);
    return dates ? [{ ...dates, vehicleId: use.vehicleId, shared: vehicleOwners(use.vehicleId, dates, timelines).some(owner => owner.driverKey !== timeline.driverKey) }] : [];
  }).sort((a, b) => a.dateFrom.localeCompare(b.dateFrom));
  const periods: DriverUsePeriod[] = [];
  let cursor = range.dateFrom;
  const dayBefore = (date: string) => new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10);
  for (const period of assigned) {
    if (cursor < period.dateFrom) periods.push({ vehicleId: null, dateFrom: cursor, dateTo: dayBefore(period.dateFrom) });
    periods.push(period);
    if (period.dateTo === range.dateTo) return periods;
    cursor = nextDay(period.dateTo);
  }
  periods.push({ vehicleId: null, dateFrom: cursor, dateTo: range.dateTo });
  return periods;
}

const line = (sources: Source[], pending: string[], hasZero = false): Line => {
  const subtotal = sources.length || hasZero ? sum(sources.map(source => source.amount)) : null;
  return { amount: pending.length ? null : subtotal, subtotal, pending: [...new Set(pending)], sources,
    ...(sources.some(s => s.estimateReason) ? {estimated:true} : {}) };
};

const trialWindow = { dateFrom: davidTrialRange.dateFrom, dateTo: '2026-10-31' };
const davidFuel = [
  { ...davidTrialRange, amount: 16023.88, label: '财务核对 · David 个人油费（不重复计入原 77 号车油费）' },
  { dateFrom: '2026-10-26', dateTo: '2026-10-31', amount: 2916.21, label: '财务核对 · 10/26 至 10/31 两笔油费' },
];
const davidInsurance = [
  { dateFrom: '2026-08-01', dateTo: '2026-08-31', amount: 1730.6675, number: '2109', label: '财务核对 · 8 月保险' },
  { dateFrom: '2026-09-01', dateTo: '2026-09-30', amount: 507.1139, number: '77', label: '财务核对 · 9 月保险' },
  { dateFrom: '2026-09-26', dateTo: '2026-10-19', amount: 507.1139 * 24 / 30, number: '77', label: '财务核对 · 10 月账期，77 号车 24/30 天' },
  { dateFrom: '2026-10-20', dateTo: '2026-10-25', amount: 2485.63 * 6 / 30, number: '3033', label: '财务核对 · 10 月账期，3033 号车 6/30 天' },
];

export function driverProfit(input: { site?: 'OAK' | 'SAV'; payops?: PayopsStatement; rosterType?: PayopsStatement['payeeType']; postedDriverId?: string; archivedWork?: boolean; range: VehicleRange; timeline: DriverTimeline; timelines: DriverTimeline[]; weekUse?: DriverUse; vehicles: OakVehicle[];
  tasks: DriverTask[]; amounts: VehicleAmount[]; sources: IncomeActivitySource[]; keyFor: (name: string) => string | null;
  repairStatus: RepairFeedStatus; settlements?: ProfitSettlement[]; vehicleMileage?: Record<string, FuelMileageContext> }): DriverProfit {
  const { range, timeline, timelines, vehicles, tasks, amounts, sources, keyFor, settlements = [], vehicleMileage = {} } = input;
  const belongs = (name: string) => keyFor(name) === timeline.driverKey;
  const work = tasks.filter(task => (task.postedWork ? task.postedWork.driverId === input.postedDriverId : belongs(task.driverName)) && inRange(task.workDate, range));
  const wages = amounts.filter(record => record.category === 'labor' && record.payroll && belongs(record.payroll.sheetName) && overlap(record, range));
  const gaps = incomeActivityGaps(wages, sources, range);
  const rated = summarizeIncome(work);
  const incomeIssues = [...(rated.pendingCount ? [`${rated.pendingCount} 段作业待计价`] : []), ...(gaps.length ? [`${gaps.length} 张工资周表的作业待同步`] : [])];
  if (input.archivedWork) incomeIssues.push('区间内有已归档的 Excel 作业，未计入收入，不计算整段净盈亏');
  if (!work.length && !incomeIssues.length) incomeIssues.push('区间内没有有效的已入账作业');
  const income = line(rated.pricedCount ? [{ ...range, amount: rated.amount, label: `${rated.pricedCount} 段已计价作业` }] : [], incomeIssues, !!work.length && !rated.pendingCount);
  const laborSources = wages.map(record => ({ ...overlap(record, range)!, label: `${record.payroll!.fileName} · ${record.payroll!.sheetName}`, amount: allocateVehicleAmount(record, range).allocatedAmount }));
  const laborCover: VehicleRange[] = [...wages];
  const periods: DriverUsePeriod[] = input.weekUse && !timeline.uses.length
    ? [{ ...range, vehicleId: input.weekUse.vehicleId, fromWork: true }] : usePeriods(timeline, range, timelines);
  const manualWages: VehicleAmount[] = [];
  const otherSources: Source[] = [];
  const laborIssues: string[] = [];
  // A hand-entered SAV expense belongs to the driver only for their verified
  // days on the truck. Prorate against the original entry, never the clipped one.
  if (input.site === 'SAV') {
    for (const period of periods) {
      if (!period.vehicleId || period.shared || period.fromWork) continue;
      for (const item of amounts) {
        if (item.vehicleId !== period.vehicleId || item.payroll || !['labor', 'other'].includes(item.category)) continue;
        const dates = overlap(period, item);
        if (!dates) continue;
        const amount = allocateVehicleAmount(item, dates).allocatedAmount;
        if (item.category === 'other') {
          otherSources.push({ ...dates, amount, label: item.note || '其他费用 #' + item.id });
        } else {
          if (laborCover.some(p => overlap(p, dates))) {
            laborIssues.push('手工工资 #' + item.id + ' 与已有工资日期重叠，需核对');
            continue;
          }
          manualWages.push({ ...item, ...dates });
          laborSources.push({ ...dates, amount, label: '手工工资 #' + item.id });
          laborCover.push(dates);
        }
      }
    }
  }
  const confirmed = settlements.filter(item => item.status === 'confirmed' && belongs(item.subject) && overlap({ dateFrom: item.weekStart, dateTo: item.weekEnd }, range));
  for (const item of confirmed) {
    const dates = { dateFrom: item.weekStart, dateTo: item.weekEnd };
    if (wages.some(wage => overlap(wage, dates))) continue;
    if (manualWages.some(wage => overlap(wage, dates))) {
      laborIssues.push('手工工资与已确认周结算日期重叠，需核对');
      continue;
    }
    const gross = sum([item.baseAmount, ...item.adjustments.filter(a => a.kind === 'allowance').map(a => a.amount)]);
    laborSources.push({ ...overlap(dates, range)!, label: `已确认周结算 #${item.id}`, amount: allocateVehicleAmount({ ...dates, amount: gross }, range).allocatedAmount });
    laborCover.push(dates);
  }
  // A preview is for a whole PayOps week. Never combine a weekly total with
  // overlapping local entries or infer a salary from the truck number.
  const sheet = input.payops;
  if (sheet) {
    const trucks = new Set(sheet.trucks.split(',').map(code => code.trim()).filter(Boolean));
    const possibleManual = amounts.some(entry => entry.category === 'labor' && !entry.payroll && overlap(entry, sheet)
      && (periods.some(period => period.vehicleId === entry.vehicleId && overlap(period, entry))
        || vehicles.some(v => v.id === entry.vehicleId && (belongs(v.driverName) || trucks.has(v.vehicleNumber ?? '')))));
    if (!payopsEligible(sheet) || !belongs(sheet.name) || (input.postedDriverId && sheet.driverId !== input.postedDriverId)
        || sheet.dateFrom !== range.dateFrom || sheet.dateTo !== range.dateTo) {
      laborIssues.push('PayOps 工资单与司机、周期或确认状态不符');
    } else if (laborCover.length || possibleManual) {
      const [local] = laborSources;
      if (possibleManual || laborSources.length !== 1 || local.amount !== sheet.amount ||
          !laborCover.some(period => period.dateFrom === sheet.dateFrom && period.dateTo === sheet.dateTo)) {
        laborIssues.push('本周已有本地工资或周结算，未重复计入 PayOps 工资');
      } else {
        local.label += ' · 与 PayOps 一致，仅计一次';
      }
    } else {
      laborSources.push({ ...range, amount: sheet.amount, label: 'PayOps 工资单 #' + sheet.id });
      laborCover.push(range);
    }
  }
  const missingWages = new Set(work.filter(task => !laborCover.some(period => inRange(task.workDate, period))).map(task => task.workDate));
  const labor = line(laborSources, [...laborIssues, ...(!laborSources.length ? ['暂无可归属到该司机的工资'] : []), ...(missingWages.size ? [`${missingWages.size} 个作业日缺少司机工资`] : [])]);
  if (sheet?.changed && labor.amount != null) {
    labor.sources[0].label += ' · 核对后有修改';
  }

  const fuelSources: Source[] = [], insuranceSources: Source[] = [];
  let hasMileageFuel = false;
  const fuelIssues: string[] = [], insuranceIssues: string[] = [];
  const trial = input.site !== 'SAV' && timeline.driverKey === davidDriverKey;
  if (trial) {
    for (const item of davidFuel) {
      if (contains(range, item)) fuelSources.push(item);
      else if (overlap(range, item)) fuelIssues.push(`${item.dateFrom} 至 ${item.dateTo} 只有财务总额，缺少可拆分的加油日期`);
    }
    for (const item of davidInsurance) {
      const selected = overlap(item, range);
      if (!selected) continue;
      const vehicleId = vehicles.find(vehicle => vehicle.vehicleNumber === item.number)?.id;
      const covered = periods.filter(period => period.vehicleId === vehicleId && !period.shared).flatMap(period => {
        const dates = overlap(period, selected);
        return dates ? [dates] : [];
      });
      if (!covers(covered, selected)) insuranceIssues.push(`${item.number} 号车的财务保险分摊与换车记录不一致`);
      for (const dates of covered) insuranceSources.push({ ...dates, vehicleId, label: item.label, amount: allocateVehicleAmount(item, dates).allocatedAmount });
    }
    if (overlap(range, { dateFrom: '2026-10-26', dateTo: '2026-10-31' })) insuranceIssues.push('10/26 至 10/31 的个人保险分摊未确认');
  }

  const payopsType = sheet?.payeeType ?? input.rosterType;
  const roles = new Set([...[...wages, ...manualWages].map(wage => wage.payeeType),
    ...work.map(task => task.postedWork && payopsType ? payopsType : taskPayeeType(task)),
    ...confirmed.map(item => item.payeeType)].filter(Boolean));
  if (sheet) roles.add(sheet.payeeType);
  const owner = roles.size === 1 && roles.has('owner');
  const ownerInsurance = owner || (!roles.size && input.rosterType === 'owner');
  let needsInsurance = false;
  for (const period of periods) {
    const windows = trial ? [overlap(period, { dateFrom: range.dateFrom, dateTo: '2026-07-31' }), overlap(period, { dateFrom: '2026-11-01', dateTo: range.dateTo })].filter((value): value is VehicleRange => !!value) : [period];
    for (const window of windows) {
      if (!period.vehicleId || period.shared) {
        const reason = period.shared ? '用车日期与另一位司机重叠' : '核算区间有日期未登记用车';
        fuelIssues.push(reason);
        if (!ownerInsurance) insuranceIssues.push(reason);
        continue;
      }
      const vehicleId = period.vehicleId;
      const number = vehicles.find(vehicle => vehicle.id === vehicleId)?.vehicleNumber ?? vehicleId;
      const ledger = amounts.filter(record => record.vehicleId === vehicleId && overlap(record, window));
      const fuel = ledger.filter(record => record.category === 'fuel');
      if (!covers(fuel, window)) fuelIssues.push(`${number} 号车缺少该用车周期的油费明细`);
      for (const record of fuel) {
        const dates = overlap(record, window)!;
        // The timeline clips this driver's share; the denominator is always the whole truck bill.
        const result = allocateFuelAmount(record, dates, vehicleMileage[vehicleId]);
        if (result.basis === 'mileage' || result.basis === 'mixed') hasMileageFuel = true;
        fuelSources.push({ ...dates, vehicleId, label: `${number} 号车 · 油费明细 #${record.id} · ${fuelBasis(result)}`,
          amount: result.allocatedAmount, estimateReason: result.estimateReason });
      }
      // The driver and the truck owner have separate payroll identities on these OAK trucks.
      const ownerTruck = input.site === 'OAK' && (number === '0527' || number === '0608');
      if (ownerInsurance || ownerTruck) {
        insuranceSources.push({ ...window, vehicleId, label: `${number} 号车 · 车主车辆，不计保险`, amount: 0 });
      } else {
        needsInsurance = true;
        const insurance = ledger.filter(record => record.category === 'insurance');
        if (!covers(insurance, window)) insuranceIssues.push(`${number} 号车缺少该用车周期的保险明细`);
        for (const record of insurance) {
          const dates = overlap(record, window)!;
          insuranceSources.push({ ...dates, vehicleId, label: `保险明细 #${record.id}`, amount: allocateVehicleAmount(record, dates).allocatedAmount });
        }
      }
    }
  }
  if (roles.size > 1 && (!trial || !contains(trialWindow, range))) insuranceIssues.push('司机和车主身份混用，需要核对保险归属');
  const fuel = line(fuelSources, fuelIssues);
  if (fuel.estimated) fuel.note = hasMileageFuel ? '部分按天暂估' : '按天暂估';
  const insurance = line(insuranceSources, insuranceIssues, ownerInsurance && !needsInsurance);
  if (insurance.amount === 0 && !needsInsurance) insurance.note = '车主车辆';
  const repairSources: Source[] = [], repairIssues: string[] = [];
  if (!owner) {
    if (roles.size > 1) repairIssues.push('司机和车主身份混用，需要核对维修费归属');
    for (const period of periods) {
      if (!period.vehicleId || period.shared) {
        repairIssues.push(period.shared ? '用车日期与另一位司机重叠' : '核算区间有日期未登记用车');
        continue;
      }
      const number = vehicles.find(v => v.id === period.vehicleId)?.vehicleNumber ?? period.vehicleId;
      const rows = amounts.filter(r => r.category === 'maintenance' && r.vehicleId === period.vehicleId && overlap(r, period));
      const issue = maintenanceReviewIssue(input.repairStatus, period.vehicleId, rows);
      if (issue) { repairIssues.push(`${number} 号车：${issue}`); continue; }
      for (const r of rows) repairSources.push({ ...overlap(r, period)!, vehicleId: period.vehicleId,
        label: `${number} 号车 · ${r.source === 'repair' ? '维修单 ' + r.note : '人工维修明细 #' + r.id}`,
        amount: allocateVehicleAmount(r, period).allocatedAmount });
    }
  }
  const maintenance = line(repairSources, repairIssues, !repairIssues.length);
  const other = otherSources.length ? line(otherSources, []) : undefined;
  const net = income.amount != null && labor.amount != null && fuel.amount != null && insurance.amount != null && maintenance.amount != null
    ? sum([income.amount, -labor.amount, -fuel.amount, -insurance.amount, -maintenance.amount, -(other?.amount ?? 0)]) : null;
  return { income, labor, fuel, insurance, maintenance, ...(other && { other }), net, periods };
}
