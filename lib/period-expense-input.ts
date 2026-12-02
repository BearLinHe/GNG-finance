import { validatePeriod } from "./warehouse-accounts";

export function periodExpenseInput(body: Record<string, unknown>) {
  const category = body.category;
  if (category !== "transport" && category !== "domestic") throw new Error("仓库支出请按科目登记");
  const standardName = String(body.standardName || "").trim();
  if (!standardName || standardName.length > 200) throw new Error("请输入有效的费用项目");
  const start = String(body.periodStart || ""), end = String(body.periodEnd || "");
  validatePeriod({ start, end });
  const amount = body.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 9999999999.99 ||
    Math.round(amount * 100) / 100 !== amount) throw new Error("请输入有效金额，最多两位小数");
  return { category, standardName, amount, standardKind: "monthly", unit: "周期", periodStart: start, periodEnd: end,
    applicationRule: "monthly_prorated", operationMode: "unload", billingMonth: end.slice(0, 7) + "-01" } as const;
}
