import type ExcelJS from "exceljs";
import { accountTotal, warehouseAccounts, type AccountAmount } from "./warehouse-accounts";
import { excelKey } from "./warehouse-excel";
import { money } from "./money";

// The 106 chart predates payroll tax and fuel. Some codes changed meaning, not just prefix.
const legacyAccounts: Record<string, [string, string | null]> = {
  "106.1.3": ["仓租收入", "107.1.3"],
  "106.1.4": ["仓储收入", "107.1.4.2"],
  "106.2.1": ["OAK码头车队运输费", "107.2.1"],
  "106.2.1.1": ["OAK码头车队运输费-提还柜", "107.2.1.1"],
  "106.2.1.2": ["OAK码头车队运输费-送目标仓点", "107.2.1.2"],
  "106.2.4": ["人工", "107.2.4"],
  "106.2.5": ["卡板（durms pallets）", "107.2.6"],
  "106.2.6": ["缠绕膜", "107.2.7"],
  "106.3.7": ["拿货平台账号费", null],
  "106.3.8": ["快递费", "107.3.7"],
  "106.3.9": ["维修费", "107.3.8"],
  "106.3.9.1": ["维修费-维修部帮OAK仓库维修", "107.3.8.1"],
  "106.3.10": ["派送费", "107.3.9"],
  "106.3.10.1": ["派送费-local帮OAK仓库送货", null],
  "106.3.11": ["电费", "107.3.10"],
};
export const absentFromLegacy = new Set(["107.2.5", "107.3.11", "107.3.9.1", "107.3.9.2"]);

export function oakLegacyCode(original: string, label: string, amount: number) {
  const same = warehouseAccounts.find(a => a.code === original.replace(/^106\./, "107."));
  const [expected, code] = legacyAccounts[original] ?? [same?.name, same?.code];
  if (!expected || excelKey(label).replace(/:$/, "") !== excelKey(expected))
    throw new Error("旧版 OAK 科目名称或编码不符：" + original + " " + label);
  if (!code && amount !== 0) throw new Error(original + " " + label + " 有金额但未配置对应科目");
  return code;
}

// Only correct the provable double inclusion: both the Amazon subtotal and
// its parent directly add the same sibling LTL cell. Other mismatches still fail.
export function reconcileLegacyLtl(cells: Map<string, ExcelJS.Cell>, values: Map<string, number>, rows: AccountAmount[], notes: string[]) {
  const amazon = "107.2.2", ltl = "107.2.3", cost = "107.2";
  const duplicated = accountTotal(ltl, rows);
  if (!duplicated || duplicated !== values.get(ltl)) return;
  const addsExactly = (code: string, children: string[]) => {
    const terms = cells.get(code)?.formula?.replace(/[\s$]/g, "").toUpperCase().split("+");
    return terms?.length === children.length && children.every(child => {
      const address = cells.get(child)?.address;
      return address && terms.filter(term => term === address).length === 1;
    });
  };
  const extra = (code: string) => Math.round(values.get(code)! * 100) - Math.round(accountTotal(code, rows) * 100);
  if (!addsExactly(amazon, ["107.2.2.1", ltl]) || !addsExactly(cost, ["107.2.1", amazon, ltl, "107.2.4", "107.2.6", "107.2.7"])
      || extra(amazon) !== Math.round(duplicated * 100) || extra(cost) !== Math.round(duplicated * 100)) return;
  notes.push("原表成本 " + money(values.get(cost)) + " 在 Amazon 小计和成本合计中重复计算 LTL " + money(duplicated)
    + "，按明细仅计一次，成本为 " + money(accountTotal(cost, rows)) + "。");
  for (const code of [amazon, cost]) values.set(code, accountTotal(code, rows));
}
