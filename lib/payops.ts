import type { DriverProfit } from './oak-driver-accounting';
import type { VehicleRange } from './oak-vehicle-accounting';
import type { DriverWork } from './payops-work';

// A zero-dollar price is valid, but a missing price or an empty summary is not.
export function workPendingCount(driver: DriverWork) {
  if (driver.postingExempt || driver.confirmedAt) return 0;
  const missing = driver.lines.filter(l =>
    (l.status !== 'priced' && l.status !== 'included') || !Number.isFinite(l.amount)).length;
  return Math.max(driver.income.pendingCount, missing);
}

export function workPostingStatus(driver: DriverWork) {
  if (driver.postingExempt) return 'exempt';
  if (driver.confirmedAt) return 'posted';
  const {pricedCount, includedCount} = driver.income;
  if (workPendingCount(driver) || !pricedCount || pricedCount + includedCount !== driver.lines.length) return 'pending';
  return 'priced';
}

export const payopsStatuses = {
  DRAFT: '草稿', REVIEWED: '已审核', VERIFIED: '已核对', DONE: '司机确认'
} as const;

export type PayopsStatement = VehicleRange & {
  id: string;
  driverId: string;
  name: string;
  payeeType: 'driver' | 'owner';
  status: keyof typeof payopsStatuses;
  changed: boolean;
  trucks: string;
  base: number;
  fuel: number;
  weekend: number;
  unload: number;
  attendance: number;
  extra: number;
  amount: number;
};

export type PayopsReport = {
  department: string;
  departmentId: string;
  periods: VehicleRange[];
  period: VehicleRange | null;
  statements: PayopsStatement[];
  preview?: { id: string; profit: DriverProfit };
};

export type PayopsWeekStatus = VehicleRange & Record<keyof typeof payopsStatuses, number>;
export type PayopsPayrollPage = PayopsReport | { weeks: PayopsWeekStatus[] };

export function workWeekWages(period: VehicleRange, statements: PayopsStatement[]) {
  const byDriver = new Map<string, PayopsStatement | null>();
  for (const row of statements) {
    if (row.dateFrom !== period.dateFrom || row.dateTo !== period.dateTo) continue;
    // Never guess between duplicate statements or match by a shared truck.
    byDriver.set(row.driverId, byDriver.has(row.driverId) ? null : row);
  }
  return byDriver;
}

export function incomeAfterWages(driver: DriverWork, wage?: PayopsStatement | null) {
  if (!wage || wage.driverId !== driver.id || !Number.isFinite(wage.amount) ||
      !Number.isFinite(driver.income.amount) || !['priced','posted'].includes(workPostingStatus(driver))) return null;
  return payopsTotal([driver.income.amount, -wage.amount]);
}

export function payopsTotal(values: number[]) {
  return values.reduce((sum, value) => sum + Math.round(value * 100), 0) / 100;
}

export function payopsAmount(row: Pick<PayopsStatement, 'base' | 'fuel' | 'weekend' | 'unload' | 'attendance' | 'extra'>) {
  return payopsTotal([row.base, row.fuel, row.weekend, row.unload, row.attendance, row.extra]);
}

export function payopsEligible(row: PayopsStatement) {
  // A post-verification edit is an annotation, not a second Finance approval.
  return row.status === 'DONE';
}
