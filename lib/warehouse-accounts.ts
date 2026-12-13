// Only leaf accounts are posted; parent balances are calculated from their descendants.
const chart = [
  ["107.2", "成本合计"],
  ["107.2.1", "OAK车队运输服务费"],
  ["107.2.1.1", "OAK车队运输服务费-提还柜"],
  ["107.2.1.2", "OAK车队运输服务费-送目标仓点"],
  ["107.2.2", "Amazon"],
  ["107.2.2.1", "Amazon-Amazon Freight自提"],
  ["107.2.3", "LTL 车行"],
  ["107.2.3.1", "LTL 车行-Uber Freight"],
  ["107.2.3.2", "LTL 车行-Flock Freight"],
  ["107.2.3.3", "LTL 车行-Mothership"],
  ["107.2.3.4", "LTL 车行-龙海"],
  ["107.2.4", "税前人工"],
  ["107.2.5", "工资税"],
  ["107.2.6", "卡板（durms pallets）"],
  ["107.2.7", "缠绕膜"],
  ["107.3", "费用合计"],
  ["107.3.1", "煤气支出（Skyline Propane）"],
  ["107.3.2", "垃圾清理费"],
  ["107.3.3", "仓库租金"],
  ["107.3.4", "叉车租金"],
  ["107.3.5", "叉车贷款"],
  ["107.3.6", "办公费"],
  ["107.3.7", "快递费"],
  ["107.3.8", "维修费"],
  ["107.3.8.1", "维修费-维修部帮OAK仓库维修"],
  ["107.3.9", "派送费"],
  ["107.3.9.1", "派送费-长途帮OAK仓库送货"],
  ["107.3.9.2", "派送费-LA帮OAK仓库送货"],
  ["107.3.10", "电费"],
  ["107.3.11", "油费"],
  ["107.3.12", "其他费用"]
];

export const warehouseAccounts = chart.map(([code, name]) => ({
  code, name, leaf: !chart.some(([child]) => child.startsWith(code + "."))
}));
export const leafAccounts = warehouseAccounts.filter(a => a.leaf);
export const oakRentCode = "107.3.3";
export const rentIncomeAccounts = {rentIncome:"107.1.3", otherStorageIncome:"107.1.4.2"} as const;
export type RentOffsets = {rentIncome:number; gotionStorageIncome:number};
export function netRentCents(gross:number, offsets:RentOffsets) {
  return Math.round(gross*100)-Math.round(offsets.rentIncome*100)-Math.round(offsets.gotionStorageIncome*100);
}
export function sameRentOffsets(a?:RentOffsets|null,b?:RentOffsets|null) {
  return a?.rentIncome===b?.rentIncome && a?.gotionStorageIncome===b?.gotionStorageIncome;
}
export type AccountAmount = { code: string; amount: number; rentOffsets?:RentOffsets };
export type WarehouseChange = { code: string; amount: number | null; previous: number | null; rentOffsets?:RentOffsets; previousRentOffsets?:RentOffsets|null };
export type WarehousePeriod = { start: string; end: string };
export type WarehousePreview = { rows: AccountAmount[]; sheet: string; period: WarehousePeriod | null; notes?: string[] };

export function accountingPeriod(year: number, closingMonth: number): WarehousePeriod {
  const day = (m: number, d: number) => new Date(Date.UTC(year, m - 1, d)).toISOString().slice(0, 10);
  return { start: day(closingMonth - 1, 26), end: day(closingMonth, 25) };
}

export function currentAccountingPeriod(date = new Date()) {
  return accountingPeriod(date.getFullYear(), date.getMonth() + 1 + (date.getDate() > 25 ? 1 : 0));
}

export const warehousePeriodKey = (p: WarehousePeriod) => p.start + "/" + p.end;

// Menus read oldest first; the original order still determines the default period.
export function warehousePeriodOptions<T extends WarehousePeriod>(periods: readonly T[]): T[] {
  return [...periods].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

export function registeredWarehousePeriods(rows: WarehousePeriod[]): WarehousePeriod[] {
  const periods = new Map<string, WarehousePeriod>();
  for (const { start, end } of rows) {
    if (start && end) periods.set(warehousePeriodKey({ start, end }), { start, end });
  }
  return [...periods.values()].sort((a, b) => b.end.localeCompare(a.end) || b.start.localeCompare(a.start));
}

export function validatePeriod({ start, end }: WarehousePeriod) {
  for (const date of [start, end]) {
    if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
      throw new Error("请选择有效的起止日期");
  }
  if (end < start) throw new Error("结束日期不能早于开始日期");
}

export function validateAccountRows(rows: AccountAmount[]) {
  if (!Array.isArray(rows) || !rows.length || rows.length > leafAccounts.length) throw new Error("没有有效的科目明细");
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || !leafAccounts.some(a => a.code === row.code)) throw new Error("只允许保存末级支出科目");
    if (seen.has(row.code)) throw new Error(`科目重复：${row.code}`);
    seen.add(row.code);
    if (row.rentOffsets !== undefined && (row.code!==oakRentCode || !row.rentOffsets ||
      ![row.rentOffsets.rentIncome,row.rentOffsets.gotionStorageIncome].every(n=>Number.isFinite(n)&&n>=0&&n<=9999999999.99&&Math.round(n*100)/100===n)))
      throw new Error("仓租抵扣需要两项有效的当期收入，最多两位小数");
    if (!Number.isFinite(row.amount) || row.amount < 0 || row.amount > 9999999999.99 ||
      Math.round(row.amount * 100) / 100 !== row.amount) throw new Error(`${row.code} 金额无效，请输入非负金额，最多两位小数`);
  }
}

export function accountTotal(code: string, rows: AccountAmount[]) {
  return rows.filter(row => row.code === code || row.code.startsWith(code + "."))
    .reduce((cents, row) => cents + Math.round(row.amount * 100), 0) / 100;
}

// The caller holds the database transaction lock for this check and the subsequent write.
export function checkWarehouseChanges(changes: WarehouseChange[], overlaps: (AccountAmount & { exact: boolean })[]) {
  for (const change of changes) {
    const matches = overlaps.filter(r => r.code === change.code);
    if (change.amount !== null && matches.some(r => !r.exact))
      throw new Error(`科目 ${change.code} 与已登记周期重叠，请选择原周期修改`);
    const current = matches.find(r => r.exact)?.amount ?? null;
    const offsets=matches.find(r=>r.exact)?.rentOffsets;
    if(change.code===oakRentCode&&change.amount!==null&&change.amount!==current&&!change.rentOffsets&&!offsets)
      throw new Error("新增或修改仓库租金时，请同时登记仓租收入和 Gotion 仓储收入");
    if (current !== change.previous && current !== change.amount)
      throw new Error(`科目 ${change.code} 已被修改，请重新读取后核对`);
    if(change.rentOffsets && !sameRentOffsets(offsets,change.previousRentOffsets) && !sameRentOffsets(offsets,change.rentOffsets))
      throw new Error("仓库租金抵扣已被修改，请重新读取后核对");
  }
}
