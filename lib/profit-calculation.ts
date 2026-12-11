import type { SourceAllocationScope, SourceContainerExpenseFacts } from "@/lib/source-db";
import { freightAccounts, type FreightByStandard } from "./warehouse-freight";
import {oakRentCode,netRentCents} from "./warehouse-accounts";
import {money} from "./money";
import {keyText,type DomesticEntry} from "./domestic-profit";
import {feeLabels,validFeeTotal,type DirectCost} from "./direct-cost";
import {directQuoteCents,quoteBasis} from "./oak-direct-quote";
import type {SourceInitialBill} from "./source-db";
import type {
  ExpenseStandard,
  TransportPricingRule,
  WarehousePickupPricingRule
} from "@/lib/system-db";

export type ExpenseCategoryKey = "transport" | "warehouse" | "domestic";

export type MatchedExpenseLine = {
  key: string;
  category: ExpenseCategoryKey;
  accountCode?: string | null;
  standardName: string;
  condition: string;
  warehousePoint: string | null;
  quantity: number;
  unitAmount: number;
  amount: number;
  matched: boolean;
};

type PeriodLedgerFacts = {
  directRejectionUnload: boolean;
  operationMode: string | null;
  pickupDate: string | null;
  unloadDate: string | null;
  monthlyAllocationContainerCount: number;
  monthlyAllocationPosition: number;
  unloadMonthlyAllocationContainerCount?: number;
  unloadMonthlyAllocationPosition?: number;
  directMonthlyAllocationContainerCount?: number;
  directMonthlyAllocationPosition?: number;
  pickupMonthlyAllocationContainerCount?: number;
  pickupMonthlyAllocationPosition?: number;
  periodAllocations?: Record<string, { containerCount: number; position: number }>;
  freight?: FreightByStandard;
  directQuoteIncludesDray?:boolean;
};

type ProfitFacts = SourceContainerExpenseFacts & PeriodLedgerFacts;

const expenseCategories: Array<{ key: ExpenseCategoryKey; label: string }> = [
  { key: "transport", label: "车队支出" },
  { key: "warehouse", label: "仓库支出" },
  { key: "domestic", label: "国内支出" }
];

function normalizedPoint(value: string | null | undefined) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function getMonthlyExpenseAllocationScope(
  standard: Pick<ExpenseStandard, "category" | "operation_mode" | "is_period_ledger">
): SourceAllocationScope {
  if (standard.is_period_ledger) return "unload";
  if (standard.category === "transport") return "pickup";
  return standard.operation_mode === "direct_delivery" ? "direct_delivery" : "unload";
}

export function calculateContainerExpenses(
  facts: ProfitFacts,
  transportRules: TransportPricingRule[],
  warehousePickupRules: WarehousePickupPricingRule[] = [],
  fixedStandards: ExpenseStandard[] = []
) {
  const isUnload = facts.operationMode === "unload";
  const isDirect = facts.operationMode === "direct_delivery";
  const isDirectRejectionUnload = isDirect && facts.directRejectionUnload;
  const fixedConditions: Record<string, { matched: boolean; condition: string }> = {
    pickup_out: {
      matched: isUnload || isDirect || facts.pickupOut || Boolean(facts.pickupDate),
      condition: isUnload
        ? "拆柜固定运输：奥克兰码头提柜"
        : isDirect
        ? "直送固定运输：奥克兰码头提柜"
        : "源系统已有提柜日期或已标记提柜出场"
    },
    return_empty: {
      matched: isUnload || isDirect || facts.returnEmpty,
      condition: isUnload
        ? "拆柜固定运输：奥克兰码头还空"
        : isDirect
        ? "直送固定运输：奥克兰码头还空"
        : "源系统已标记还空"
    },
    unload_pickup_out: {
      matched: isUnload || isDirectRejectionUnload,
      condition: isDirectRejectionUnload
        ? "直送拒收改拆：奥克兰码头送 Hayward 仓库"
        : "拆柜固定运输：奥克兰码头送 Hayward 仓库"
    },
    unload_return_empty: {
      matched: isUnload || isDirectRejectionUnload,
      condition: isDirectRejectionUnload
        ? "直送拒收改拆：Hayward 仓库回奥克兰码头"
        : "拆柜固定运输：Hayward 仓库回奥克兰码头"
    }
  };

  const expenseLines: MatchedExpenseLine[] = transportRules
    .filter((rule) => rule.rule_type === "fixed_route")
    .flatMap((rule) => {
      const condition = fixedConditions[rule.condition_key];
      if (!condition?.matched) return [];
      return [{
        key: `transport-rule-${rule.id}`,
        category: "transport" as const,
        standardName: rule.rule_name,
        condition: condition.condition,
        warehousePoint: rule.warehouse_point,
        quantity: 1,
        unitAmount: rule.amount,
        amount: rule.amount,
        matched: true
      }];
    });

  for (const standard of fixedStandards) {
    if (standard.standard_kind !== "fixed" || standard.application_rule !== "per_container") continue;
    if (standard.operation_mode && standard.operation_mode !== facts.operationMode
      && !(isDirectRejectionUnload && standard.operation_mode === "unload")) continue;
    expenseLines.push({
      key: `expense-standard-${standard.id}`,
      category: standard.category,
      standardName: standard.standard_name,
      condition: standard.operation_mode === "unload"
        ? `拆柜固定支出：每柜计入 1 ${standard.unit}`
        : standard.operation_mode === "direct_delivery"
        ? `直送固定支出：每柜计入 1 ${standard.unit}`
        : `固定标准：每柜计入 1 ${standard.unit}`,
      warehousePoint: null,
      quantity: 1,
      unitAmount: standard.amount,
      amount: standard.amount,
      matched: true
    });
  }

  appendPeriodCosts(facts, fixedStandards, expenseLines);
  appendDeliveryCosts(facts, transportRules, warehousePickupRules, expenseLines);
  return summarizeExpenses(expenseLines);
}

// The new ledger has no fallback to the old per-container quotes or recurring estimates.
export function calculatePeriodLedgerExpenses(facts: PeriodLedgerFacts, standards: ExpenseStandard[]) {
  const expenseLines: MatchedExpenseLine[] = [];
  const ledger = standards.filter(s => s.is_period_ledger && s.period_start && s.period_end).sort((a,b) => a.id - b.id);
  const direct = (s: ExpenseStandard) => s.category === "warehouse" && !!freightAccounts[s.account_code ?? ""];
  appendPeriodCosts(facts, ledger.filter(s => !direct(s)), expenseLines);
  const hasSharedPeriod = expenseLines.length > 0;
  for (const s of ledger.filter(direct)) {
    if(facts.directQuoteIncludesDray&&facts.operationMode==="direct_delivery"&&s.account_code==="107.2.1.1")continue;
    const lines = facts.freight?.[s.id] ?? [];
    const day = facts.unloadDate?.slice(0,10);
    const inPeriod = facts.operationMode === "unload" && day && day >= s.period_start! && day <= s.period_end!;
    if (!s.freight_revision || s.freight_total_cents !== Math.round(s.amount * 100)) {
      if ((inPeriod || lines.length) && (s.amount || lines.length || s.freight_total_cents)) expenseLines.push({
        key:`actual-${s.id}-pending`,category:s.category,accountCode:s.account_code,standardName:s.standard_name,
        condition:s.freight_revision ? "分柜明细与周期实账金额不符，待核对" : "未导入分柜明细，不按柜数均摊",
        quantity:0,unitAmount:0,amount:0,matched:false,warehousePoint:null
      });
      continue;
    }
    for (const [i,l] of lines.entries()) {
      const amount = l.cents / 100;
      expenseLines.push({key:`actual-${s.id}-${i}`, category:s.category, accountCode:s.account_code, standardName:s.standard_name,
        condition:`${s.period_start} 至 ${s.period_end} · ${l.container} · ${l.ref} · ${l.basis}`,
        quantity:1,unitAmount:amount,amount,matched:true,warehousePoint:l.point ?? null});
    }
  }
  if (facts.operationMode === "unload" && !hasSharedPeriod && expenseLines.some(l=>l.matched)) {
    expenseLines.push({key:"shared-period-missing",category:"warehouse",standardName:"拆柜周期公共支出",
      condition:"已有按柜实账，拆柜周期尚无公共支出分摊",quantity:0,unitAmount:0,amount:0,matched:false,warehousePoint:null});
  }
  return { ...summarizeExpenses(expenseLines), hasAllocatedCosts: expenseLines.length > 0 && expenseLines.every(line => line.matched) };
}

function appendPeriodCosts(facts: PeriodLedgerFacts, standards: ExpenseStandard[], expenseLines: MatchedExpenseLine[]) {
  const isUnload = facts.operationMode === "unload", isDirect = facts.operationMode === "direct_delivery";
  const isDirectRejectionUnload = isDirect && facts.directRejectionUnload;
  const remainderOffsets = new Map<string, number>();
  for (const standard of standards) {
    if (standard.standard_kind !== "monthly" || standard.application_rule !== "monthly_prorated") continue;
    if (standard.is_period_ledger && !isUnload) continue;
    const allocationScope = getMonthlyExpenseAllocationScope(standard);
    if (allocationScope === "pickup" && !isUnload && !isDirect) continue;
    if (allocationScope !== "pickup" && standard.operation_mode && standard.operation_mode !== facts.operationMode
      && !(isDirectRejectionUnload && standard.operation_mode === "unload")) continue;
    const allocationDate = (allocationScope === "unload" ? facts.unloadDate : facts.pickupDate)?.slice(0, 10) || null;
    const dateLabel = allocationScope === "unload" ? "拆柜" : "提柜";
    const containerLabel = allocationScope === "pickup" ? "拆柜及直送柜" : allocationScope === "unload" ? "拆柜" : "直送柜";
    const unloadMonth = allocationDate?.slice(0, 7) || null;
    const standardMonth = standard.billing_month?.slice(0, 7) || null;
    const hasPeriod = Boolean(standard.period_start && standard.period_end);
    if (hasPeriod && (!allocationDate
      || allocationDate < standard.period_start!
      || allocationDate > standard.period_end!)) continue;
    if (!hasPeriod && standardMonth && standardMonth !== unloadMonth) continue;
    const periodKey = hasPeriod
      ? `${allocationScope}:${standard.period_start}:${standard.period_end}`
      : null;
    const periodAllocation = periodKey ? facts.periodAllocations?.[periodKey] : null;
    const containerCount = Math.max(hasPeriod
      ? periodAllocation?.containerCount || 0
      : allocationScope === "pickup"
      ? facts.pickupMonthlyAllocationContainerCount || 0
      : allocationScope === "direct_delivery"
      ? facts.directMonthlyAllocationContainerCount ?? facts.monthlyAllocationContainerCount
      : facts.unloadMonthlyAllocationContainerCount ?? facts.monthlyAllocationContainerCount,
    0);
    if (!allocationDate || containerCount === 0) {
      expenseLines.push({
        key: `expense-standard-${standard.id}-unmatched`,
        category: standard.category,
        accountCode: standard.account_code,
        standardName: `${standard.standard_name}未分摊`,
        condition: allocationDate
          ? `${hasPeriod ? `${standard.period_start} 至 ${standard.period_end}` : unloadMonth} 暂无可用于均摊的${containerLabel}数`
          : `源系统缺少${dateLabel}日期，无法归属费用月份`,
        warehousePoint: null,
        quantity: 0,
        unitAmount: standard.amount,
        amount: 0,
        matched: false
      });
      continue;
    }
    const isOakRent = Boolean(standard.is_period_ledger && standard.category==="warehouse" && standard.account_code===oakRentCode);
    const offsets = isOakRent ? standard.rentOffsets : undefined;
    const totalCents = offsets ? netRentCents(standard.amount,offsets) : Math.round(standard.amount * 100);
    const basis = offsets
      ? `仓库租金 ${money(standard.amount)} − 仓租收入 ${money(offsets.rentIncome)} − 仓储收入-其他（仅 Gotion） ${money(offsets.gotionStorageIncome)} = ${money(totalCents/100)}`
      : `${standard.standard_name} ${money(standard.amount)}${isOakRent?"（原登记毛额，收入抵扣未登记）":""}`;
    const baseCents = Math.floor(totalCents / containerCount);
    const remainderCents = totalCents - baseCents * containerCount;
    const position = Math.max(hasPeriod
      ? periodAllocation?.position || 1
      : allocationScope === "pickup"
      ? facts.pickupMonthlyAllocationPosition || 1
      : allocationScope === "direct_delivery"
        ? facts.directMonthlyAllocationPosition ?? facts.monthlyAllocationPosition
        : facts.unloadMonthlyAllocationPosition ?? facts.monthlyAllocationPosition,
    1);
    // Rotate the extra cents across ledger lines, so both each line and the whole period balance.
    const offset = periodKey && standard.is_period_ledger ? remainderOffsets.get(periodKey) ?? 0 : 0;
    if (periodKey && standard.is_period_ledger) remainderOffsets.set(periodKey, (offset + remainderCents) % containerCount);
    const receivesCent = (position - 1 - offset + containerCount) % containerCount < remainderCents;
    const allocatedAmount = (baseCents + (receivesCent ? 1 : 0)) / 100;
    const periodLabel = standard.period_start && standard.period_end
      ? `${standard.period_start.slice(5).replace("-", "/")}-${standard.period_end.slice(5).replace("-", "/")}`
      : null;
    expenseLines.push({
      key: `expense-standard-${standard.id}-${hasPeriod ? standard.period_start : unloadMonth}`,
      category: standard.category,
      accountCode: standard.account_code,
      standardName: periodLabel
        ? `${standard.standard_name}均摊（${periodLabel}）`
        : `${unloadMonth} ${standard.standard_name}均摊`,
      condition: `${hasPeriod ? `${standard.period_start} 至 ${standard.period_end}` : unloadMonth} ${basis} ÷ ${dateLabel}日期在${hasPeriod ? "周期内" : "当月"}的 ${containerCount} 个${containerLabel}`,
      warehousePoint: null,
      quantity: 1,
      unitAmount: allocatedAmount,
      amount: allocatedAmount,
      matched: true
    });
  }

}

function appendDeliveryCosts(facts: ProfitFacts, transportRules: TransportPricingRule[], warehousePickupRules: WarehousePickupPricingRule[], expenseLines: MatchedExpenseLine[]) {
  const isUnload = facts.operationMode === "unload", isDirect = facts.operationMode === "direct_delivery";
  const isDirectRejectionUnload = isDirect && facts.directRejectionUnload;
  if (isUnload || isDirectRejectionUnload) {
    type DeliveryMethod = "卡派" | "自提";
    type MethodGroup = {
      deliveryMethod: DeliveryMethod;
      warehousePoint: string | null;
      proportion: number;
      appointmentCount: number;
    };
    const groups = new Map<string, MethodGroup>();
    const unresolved = new Map<string, { warehousePoint: string | null; proportion: number }>();

    for (const allocation of facts.warehouseAllocations || []) {
      const point = normalizedPoint(allocation.warehousePoint);
      if (!point || allocation.proportion <= 0) continue;
      const methods = (facts.methodAllocations || []).filter(
        (item) => item.orderDetailId === allocation.orderDetailId && (item.deliveryMethod === "卡派" || item.deliveryMethod === "自提")
      );
      if (!methods.length) {
        const current = unresolved.get(point);
        unresolved.set(point, {
          warehousePoint: allocation.warehousePoint,
          proportion: (current?.proportion || 0) + allocation.proportion
        });
        continue;
      }

      const totalPallets = methods.reduce((sum, item) => sum + Math.max(item.appointmentPallets, 0), 0);
      for (const method of methods) {
        const share = totalPallets > 0
          ? Math.max(method.appointmentPallets, 0) / totalPallets
          : 1 / methods.length;
        const methodPoint = normalizedPoint(method.warehousePoint) || point;
        const key = `${method.deliveryMethod}|${methodPoint}`;
        const current = groups.get(key);
        groups.set(key, {
          deliveryMethod: method.deliveryMethod as DeliveryMethod,
          warehousePoint: method.warehousePoint || allocation.warehousePoint,
          proportion: (current?.proportion || 0) + allocation.proportion * share,
          appointmentCount: Math.max(current?.appointmentCount || 0, method.appointmentCount)
        });
      }
    }

    const rejectionCounts = new Map<string, number>();
    const unknownRejections = new Map<string, number>();
    for (const rejection of facts.rejectionTrips || []) {
      const point = normalizedPoint(rejection.warehousePoint);
      if (!point) continue;
      if (rejection.deliveryMethod === "卡派" || rejection.deliveryMethod === "自提") {
        const key = `${rejection.deliveryMethod}|${point}`;
        rejectionCounts.set(key, (rejectionCounts.get(key) || 0) + rejection.rejectionCount);
      } else if (!isDirectRejectionUnload || rejection.deliveryMethod !== "直送") {
        unknownRejections.set(point, (unknownRejections.get(point) || 0) + rejection.rejectionCount);
      }
    }

    const methodsByPoint = new Map<string, Set<DeliveryMethod>>();
    for (const group of groups.values()) {
      const point = normalizedPoint(group.warehousePoint);
      if (!point) continue;
      const methods = methodsByPoint.get(point) || new Set<DeliveryMethod>();
      methods.add(group.deliveryMethod);
      methodsByPoint.set(point, methods);
    }

    for (const [key, group] of groups) {
      const point = normalizedPoint(group.warehousePoint);
      const fallbackRejections = methodsByPoint.get(point)?.size === 1 ? unknownRejections.get(point) || 0 : 0;
      const rejectionCount = (rejectionCounts.get(key) || 0) + fallbackRejections;
      const quantity = Number((group.proportion * (1 + rejectionCount)).toFixed(6));
      const isPickup = group.deliveryMethod === "自提";
      const rule = isPickup
        ? warehousePickupRules.find((item) => normalizedPoint(item.warehouse_point) === point)
        : transportRules.find(
          (item) => item.rule_type === "amazon_warehouse" && normalizedPoint(item.warehouse_point) === point
        );
      const amount = Number(((rule?.amount || 0) * quantity).toFixed(2));
      const proportionLabel = `${(group.proportion * 100).toFixed(2)}%`;
      const methodLabel = isPickup ? "自提" : "卡派";
      expenseLines.push({
        key: `unload-${isPickup ? "pickup" : "delivery"}-${point}`,
        category: isPickup ? "warehouse" : "transport",
        standardName: rule?.rule_name || `${methodLabel}费用未匹配（${group.warehousePoint || point}）`,
        condition: rejectionCount > 0
          ? `${isDirectRejectionUnload ? "改拆后" : ""}${methodLabel}预约；分仓比例 ${proportionLabel}；拒收重送 ${rejectionCount} 次`
          : `${isDirectRejectionUnload ? "改拆后" : ""}${methodLabel}预约；分仓比例 ${proportionLabel}`,
        warehousePoint: group.warehousePoint,
        quantity,
        unitAmount: rule?.amount || 0,
        amount,
        matched: Boolean(rule)
      });
    }

    for (const [point, allocation] of unresolved) {
      expenseLines.push({
        key: `unload-method-unmatched-${point}`,
        category: "transport",
        standardName: `${isDirectRejectionUnload ? "改拆后" : ""}配送方式未确定（${allocation.warehousePoint || point}）`,
        condition: `分仓比例 ${(allocation.proportion * 100).toFixed(2)}%；源系统暂无有效的自提或卡派预约`,
        warehousePoint: allocation.warehousePoint,
        quantity: allocation.proportion,
        unitAmount: 0,
        amount: 0,
        matched: false
      });
    }

    for (const [point, rejectionCount] of unknownRejections) {
      if (methodsByPoint.get(point)?.size === 1) continue;
      expenseLines.push({
        key: `unload-rejection-method-unmatched-${point}`,
        category: "transport",
        standardName: `拒收配送方式未确定（${point}）`,
        condition: `源系统存在 ${rejectionCount} 次拒收，但无法确认属于自提或卡派`,
        warehousePoint: point,
        quantity: rejectionCount,
        unitAmount: 0,
        amount: 0,
        matched: false
      });
    }
  }

  if (isDirect) {
    const directPoints = new Map<string, string | null>();
    for (const allocation of facts.warehouseAllocations || []) {
      const point = normalizedPoint(allocation.warehousePoint);
      if (point) directPoints.set(point, allocation.warehousePoint);
    }
    if (!directPoints.size) {
      for (const trip of facts.deliveryTrips || []) {
        const point = normalizedPoint(trip.warehousePoint);
        if (point) directPoints.set(point, trip.warehousePoint);
      }
    }

    for (const [point, warehousePoint] of directPoints) {
      const rule = transportRules.find(
        (item) => item.rule_type === "amazon_warehouse" && normalizedPoint(item.warehouse_point) === point
      );
      expenseLines.push({
        key: `direct-delivery-${point}`,
        category: "transport",
        standardName: rule?.rule_name || `送仓费用未匹配（${warehousePoint || point}）`,
        condition: "直送固定运输：按目的仓点计入一次完整车主价",
        warehousePoint,
        quantity: 1,
        unitAmount: rule?.amount || 0,
        amount: rule?.amount || 0,
        matched: Boolean(rule)
      });
    }
  }

}

function summarizeExpenses(expenseLines: MatchedExpenseLine[]) {
  const expenses = expenseCategories.map((category) => {
    const rows = expenseLines.filter((item) => item.category === category.key && item.matched);
    return {
      ...category,
      amount: Number(rows.reduce((sum, item) => sum + item.amount, 0).toFixed(2)),
      lineCount: rows.length,
      source: "matched_standard"
    };
  });
  const totalExpense = Number(expenses.reduce((sum, item) => sum + item.amount, 0).toFixed(2));

  return { expenses, expenseLines, totalExpense };
}

export function applyDomesticEntries<TInvoice extends {invoiceStatus: string}>(base:ReturnType<typeof calculatePeriodLedgerExpenses>,
  order:Pick<SourceInitialBill,"containerNumber"|"operationMode"|"sourceOrderId"> & {sourceInvoices: TInvoice[]}, entries:DomesticEntry[],directCost?:DirectCost) {
  const registered=entries.filter(e=>e.orderId===order.sourceOrderId);
  const direct=order.operationMode==="direct_delivery";
  const cost=directCost?.orderId===order.sourceOrderId&&directCost.container===keyText(order.containerNumber)?directCost:undefined;
  const beforeUnload=order.operationMode==="unload"&&cost?.beforeUnload===true;
  if(!registered.length&&!direct&&!beforeUnload&&!cost?.reviewedFees)return base;
  const lines=[...base.expenseLines];
  if(direct){
    const fixed=cost?.confirmedBase,quote=cost?.quote,matched=!!(fixed||quote);
    const amount=(fixed?.cents??(quote?directQuoteCents(quote):0))/100;
    lines.push({key:"direct-container-base",category:"transport",standardName:fixed?"直送基础成本（按柜确认）":"直送基础成本（仓点标准）",
      condition:fixed?.basis??(quote?quoteBasis(quote):"未匹配到适用的仓点报价，不使用销售表成本价"),
      warehousePoint:fixed?.destination??quote?.destination??cost?.destination??null,quantity:matched?1:0,matched,unitAmount:amount,amount});
    if(!registered.length)lines.push({key:"domestic-share-pending",category:"domestic",standardName:"国内利润分成",
      condition:"尚未匹配到本柜的 OAK 销售表国内利润记录",warehousePoint:null,quantity:0,matched:false,unitAmount:0,amount:0});
  }
  if(cost?.reviewedFees){
    const condition=[cost.container,cost.invoice,cost.file,`${cost.sheet} 第 ${cost.row} 行`].join(" · ");
    if(cost.reviewedFees.mode===order.operationMode&&validFeeTotal(cost)){
      // The standard already includes delivery. Only independently reviewed extras can supplement it.
      for(const f of cost.reviewedFees.lines.filter(f=>!direct||f.kind!=="delivery"))lines.push({key:"reviewed-fee-"+f.kind,category:f.kind==="unloading"?"warehouse":"transport",
        standardName:feeLabels[f.kind],condition,warehousePoint:cost.destination||null,quantity:1,matched:true,unitAmount:f.cents/100,amount:f.cents/100});
    }else lines.push({key:"reviewed-fee-pending",category:"transport",standardName:"按柜费用待核对",condition,
      warehousePoint:null,quantity:0,matched:false,unitAmount:0,amount:0});
  }else if(beforeUnload&&cost){
    lines.push({key:"direct-container-base",category:"transport",standardName:"拒收改拆前直送成本",
      condition:[cost.container,cost.file,`${cost.sheet} 第 ${cost.row} 行`].join(" · "),warehousePoint:cost.destination||null,
      quantity:1,matched:true,unitAmount:cost.cents/100,amount:cost.cents/100});
  }
  for(const e of registered){
    const matched=e.container===keyText(order.containerNumber);
    const amount=matched?e.cents/100:0;
    lines.push({key:`domestic-container-${e.id}`,category:"domestic",standardName:"国内利润分成",
      condition:[e.container,e.invoice,e.file,`${e.sheet} 第 ${e.row} 行`,matched?"":"柜号已变更，待核对"].filter(Boolean).join(" · "),
      matched,quantity:matched?1:0,warehousePoint:null,unitAmount:amount,amount});
  }
  if(!direct&&!base.hasAllocatedCosts&&!lines.some(l=>!l.matched)){
    lines.push({key:"base-costs-pending",category:"warehouse",
      standardName:"拆柜周期公共支出",
      condition:"已登记按柜支出，拆柜周期公共支出尚未确认",matched:false,quantity:0,unitAmount:0,amount:0,warehousePoint:null});
  }
  return {...summarizeExpenses(lines),expenseLines:lines,hasAllocatedCosts:(direct||base.hasAllocatedCosts)&&lines.every(l=>l.matched)&&order.sourceInvoices.some(i=>i.invoiceStatus!=="void")};
}
