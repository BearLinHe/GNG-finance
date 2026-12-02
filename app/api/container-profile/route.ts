import { NextResponse } from "next/server";
import {
  getSourceContainerExpenseFacts,
  getSourceContainerProfile,
  getSourceInitialBillExact
} from "@/lib/source-db";
import {
  getBillsBySourceOrderIds,
  listContainerAmountItems,
  listExpenseStandards, loadOrderFreight
} from "@/lib/system-db";
import { calculatePeriodLedgerExpenses } from "@/lib/profit-calculation";

import { loadPeriodAllocations } from "@/lib/container-period-expenses";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const query = url.searchParams.get("containerNumber") || "";
    const profile = await getSourceContainerProfile(query);

    if (!profile) {
      return NextResponse.json({ profile: null, items: [] });
    }

    const [items, sourceInitialBill, localBills, expenseFactsByOrder, expenseStandards] = await Promise.all([
      listContainerAmountItems(profile.sourceOrderId),
      getSourceInitialBillExact(profile.sourceOrderId),
      getBillsBySourceOrderIds([profile.sourceOrderId]),
      getSourceContainerExpenseFacts([profile.sourceOrderId]),
      listExpenseStandards()
    ]);
    const localBill = localBills.get(profile.sourceOrderId) || null;
    const incomeAmount = Number(
      sourceInitialBill?.sourceInvoiceTotalAmount
      ?? profile.invoiceTotalAmount
      ?? localBill?.preset_receivable_amount
      ?? 0
    );

    const expenseFacts = expenseFactsByOrder.get(profile.sourceOrderId) || {
      sourceOrderId: profile.sourceOrderId,
      directRejectionUnload: false,
      pickupOut: profile.pickupOut,
      returnEmpty: profile.returnEmpty,
      warehouseAllocations: [],
      methodAllocations: [],
      rejectionTrips: [],
      deliveryTrips: profile.deliveryTrips
    };
    const allocationsFor = await loadPeriodAllocations(expenseStandards);
    const freight = await loadOrderFreight(expenseStandards, [profile.sourceOrderId]);
    const { expenses, expenseLines, totalExpense, hasAllocatedCosts } = calculatePeriodLedgerExpenses({
      ...expenseFacts,
      freight: freight.get(profile.sourceOrderId),
      operationMode: profile.operationMode,
      pickupDate: profile.pickupDate,
      unloadDate: profile.plannedUnloadAt,
      monthlyAllocationContainerCount: 0, monthlyAllocationPosition: 0,
      periodAllocations: allocationsFor(profile.sourceOrderId)
    }, expenseStandards);

    return NextResponse.json({
      profile,
      items,
      profitSummary: {
        income: {
          label: "源系统有效账单汇总",
          amount: Number(incomeAmount.toFixed(2)),
          source: sourceInitialBill ? "initial_bill" : localBill ? "system_bill" : "not_found",
          billId: localBill?.id || null
        },
        expenses,
        expenseLines,
        totalExpense: Number(totalExpense.toFixed(2)),
        netProfit: hasAllocatedCosts ? Number((incomeAmount - totalExpense).toFixed(2)) : null
      }
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取柜号信息失败" },
      { status: 500 }
    );
  }
}
