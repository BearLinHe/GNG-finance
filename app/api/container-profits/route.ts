import { NextResponse } from "next/server";
import { calculatePeriodLedgerExpenses } from "@/lib/profit-calculation";
import {
  getSourceContainerExpenseFacts,
  searchSourceContainerProfitRows
} from "@/lib/source-db";
import {
  listExpenseStandards, loadOrderFreight
} from "@/lib/system-db";

import { loadPeriodAllocations } from "@/lib/container-period-expenses";

export const dynamic = "force-dynamic";

type ProfitResponse = {
  rows: Array<Record<string, unknown>>;
  totalCount: number;
  page: number;
  pageSize: number;
  pageSummary: {
    income: number;
    expense: number;
    profit: number | null;
    pendingCount: number;
    profitableCount: number;
    lossCount: number;
    breakEvenCount: number;
  };
};

const profitGlobal = globalThis as typeof globalThis & {
  gngContainerProfitCache?: Map<string, { expiresAt: number; payload: ProfitResponse }>;
};
const responseCache: Map<string, { expiresAt: number; payload: ProfitResponse }> =
  profitGlobal.gngContainerProfitCache ?? (profitGlobal.gngContainerProfitCache = new Map());
const CACHE_TTL_MS = 10 * 60 * 1000;

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const page = Math.max(Number(url.searchParams.get("page") || 1), 1);
    const pageSize = Math.min(Math.max(Number(url.searchParams.get("pageSize") || 100), 10), 300);
    const search = url.searchParams.get("search") || "";
    const customerName = url.searchParams.get("customerName") || "";
    const dateField = url.searchParams.get("dateField") || "";
    const dateFrom = url.searchParams.get("dateFrom") || "";
    const dateTo = url.searchParams.get("dateTo") || "";
    const requestedMode = url.searchParams.get("operationMode") || "";
    const operationMode = ["unload", "direct_delivery"].includes(requestedMode) ? requestedMode : undefined;
    const forceRefresh = url.searchParams.get("refresh") === "1";
    const expenseStandards = await listExpenseStandards();
    const standardsVersion = expenseStandards.map(s => [s.id, s.updated_at, s.freight_revision]);
    const cacheKey = JSON.stringify({ page, pageSize, search, customerName, dateField, dateFrom, dateTo, operationMode, standardsVersion });
    const cached = responseCache.get(cacheKey);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      return NextResponse.json(cached.payload, {
        headers: { "X-Finance-Cache": "HIT" }
      });
    }

    const sourceRows = await searchSourceContainerProfitRows({
      search, customerName, dateField, dateFrom, dateTo, operationMode, page, pageSize
    });
    const expenseFacts = await getSourceContainerExpenseFacts(
      sourceRows.map((row) => row.sourceOrderId),
      forceRefresh
    );
    const allocationsFor = await loadPeriodAllocations(expenseStandards, forceRefresh);
    const freight = await loadOrderFreight(expenseStandards, sourceRows.map(r => r.sourceOrderId));

    const rows = sourceRows.map((row) => {
      const facts = expenseFacts.get(row.sourceOrderId) || {
        sourceOrderId: row.sourceOrderId,
        directRejectionUnload: false,
        pickupOut: false,
        returnEmpty: false,
        warehouseAllocations: [],
        methodAllocations: [],
        rejectionTrips: [],
        deliveryTrips: []
      };
      const expense = calculatePeriodLedgerExpenses({
        ...facts,
        freight: freight.get(row.sourceOrderId),
        operationMode: row.operationMode,
        pickupDate: row.pickupDate,
        unloadDate: row.unloadDate,
        monthlyAllocationContainerCount: 0, monthlyAllocationPosition: 0,
        periodAllocations: allocationsFor(row.sourceOrderId)
      }, expenseStandards);
      const incomeAmount = Number(row.sourceInvoiceTotalAmount || 0);

      return {
        ...row,
        directRejectionUnload: facts.directRejectionUnload,
        incomeAmount: Number(incomeAmount.toFixed(2)),
        expenses: expense.expenses,
        expenseLines: expense.expenseLines,
        expenseAmount: expense.totalExpense,
        netProfit: expense.hasAllocatedCosts ? Number((incomeAmount - expense.totalExpense).toFixed(2)) : null,
        unmatchedExpenseCount: expense.expenseLines.filter((line) => !line.matched).length
      };
    });

    const payload = {
      rows,
      totalCount: sourceRows[0]?.totalCount || 0,
      page,
      pageSize,
      pageSummary: {
        income: Number(rows.reduce((sum, row) => sum + row.incomeAmount, 0).toFixed(2)),
        expense: Number(rows.reduce((sum, row) => sum + row.expenseAmount, 0).toFixed(2)),
        profit: rows.some(row => row.netProfit === null) ? null : Number(rows.reduce((sum, row) => sum + (row.netProfit ?? 0), 0).toFixed(2)),
        pendingCount: rows.filter(row => row.netProfit === null).length,
        profitableCount: rows.filter((row) => row.netProfit !== null && row.netProfit > 0).length,
        lossCount: rows.filter((row) => row.netProfit !== null && row.netProfit < 0).length,
        breakEvenCount: rows.filter((row) => row.netProfit === 0).length
      }
    } satisfies ProfitResponse;
    responseCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
    if (responseCache.size > 40) responseCache.delete(responseCache.keys().next().value as string);

    return NextResponse.json(payload, {
      headers: { "X-Finance-Cache": "MISS" }
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取单柜盈亏失败" },
      { status: 500 }
    );
  }
}
