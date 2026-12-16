import type { DriverProfit } from './oak-driver-accounting';
import type { VehicleRange } from './oak-vehicle-accounting';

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

export function payopsTotal(values: number[]) {
  return values.reduce((sum, value) => sum + Math.round(value * 100), 0) / 100;
}

export function payopsAmount(row: Pick<PayopsStatement, 'base' | 'fuel' | 'weekend' | 'unload' | 'attendance' | 'extra'>) {
  return payopsTotal([row.base, row.fuel, row.weekend, row.unload, row.attendance, row.extra]);
}

export function payopsEligible(row: PayopsStatement) {
  return row.status === 'DONE' && !row.changed;
}
