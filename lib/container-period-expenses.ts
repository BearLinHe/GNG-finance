import { getLedgerUnloadPeriodAllocations } from "./source-db";
import type { ExpenseStandard } from "./system-db";

export async function loadPeriodAllocations(standards: ExpenseStandard[], refresh = false) {
  const periods = standards.flatMap(s => {
    if (!s.is_period_ledger || !s.period_start || !s.period_end) return [];
    return [{ key: `unload:${s.period_start}:${s.period_end}`, startDate: s.period_start, endDate: s.period_end }];
  });
  const map = await getLedgerUnloadPeriodAllocations(periods, refresh);
  return (orderId: number) => {
    const result: Record<string, { containerCount: number; position: number }> = {};
    for (const [key, orders] of map) {
      const value = orders.get(orderId);
      if (value) result[key] = value;
    }
    return result;
  };
}
