import type { DriverAccountingResponse, DriverChoice, DriverProfit } from './oak-driver-accounting';
import { payopsTotal } from './payops';

export const allDriversKey = '__all__';
const costs = ['labor', 'fuel', 'insurance', 'maintenance', 'other'] as const;
type Column = 'income' | typeof costs[number];
type Amounts = Record<Column | 'expense' | 'net', number | null>;
export type FleetRow = DriverChoice & Amounts & {
  trucks: string[];
  pending: Column[];
  estimated: boolean;
  fuelNote?: string;
  fromWork: boolean;
  insuranceNote?: string;
  status: '无作业' | '未入账' | '待核对' | '暂估' | '已核算';
};

// Do not turn missing expenses into zero, even when displaying a known subtotal.
function knownSum(values: (number | null)[]) {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? payopsTotal(known) : null;
}

export function fleetRow(driver: DriverChoice, profit: DriverProfit, trucks: string[], hasWork: boolean): FleetRow {
  const { income, labor, fuel, insurance, maintenance, other, net } = profit;
  const pending = (['income', ...costs] as const).filter(key => profit[key]?.pending.length);
  const estimated = !!fuel.estimated;
  const fromWork = profit.periods.some(period => period.fromWork);
  const hasExpense = costs.some(key => profit[key]?.sources.some(s => s.amount !== 0)) || labor.subtotal != null;
  const idle = !hasWork && income.subtotal == null && !hasExpense;
  const expense = knownSum(costs.map(key => profit[key]?.subtotal ?? null));
  return {
    ...driver, trucks, pending, estimated, fromWork, fuelNote: fuel.note, insuranceNote: insurance.note,
    income: income.subtotal, labor: labor.subtotal, fuel: fuel.subtotal, insurance: insurance.subtotal,
    maintenance: maintenance.subtotal, other: other?.subtotal ?? null, net,
    expense: idle || (expense === 0 && !hasExpense && pending.some(k => k !== 'income')) ? null : expense,
    status: idle ? '无作业' : net != null ? estimated || fromWork ? '暂估' : '已核算'
      : hasWork && income.subtotal == null ? '未入账' : '待核对',
  };
}

export function summarizeFleet(rows: FleetRow[]) {
  const active = rows.filter(row => row.status !== '无作业');
  const calculated = active.filter(row => row.net !== null);
  const total = (key: keyof Amounts) => knownSum(active.map(row => row[key]));
  const complete = active.length > 0 && calculated.length === active.length;
  const totals: Amounts = {
    income: total('income'), labor: total('labor'), fuel: total('fuel'), insurance: total('insurance'),
    maintenance: total('maintenance'), other: total('other'), expense: total('expense'),
    net: complete ? total('net') : null,
  };
  return {
    rows, totals, calculatedNet: total('net'), calculatedCount: calculated.length,
    pendingCount: active.length - calculated.length, estimatedCount: active.filter(row => row.estimated).length,
  };
}

export type FleetResponse = Pick<DriverAccountingResponse, 'drivers' | 'periods' | 'range'> & {
  fleet: ReturnType<typeof summarizeFleet>;
};
