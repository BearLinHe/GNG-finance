import { NextResponse } from "next/server";
import { priceContainerRows } from "@/lib/container-profit-rows";
import { domesticLedgerScope } from "@/lib/domestic-profit-db";
import { searchSourceContainerProfitRows } from "@/lib/source-db";
import { listExpenseStandards } from "@/lib/system-db";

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
    const [expenseStandards,domestic] = await Promise.all([listExpenseStandards(),domesticLedgerScope()]);
    const standardsVersion = expenseStandards.map(s => [s.id, s.updated_at, s.freight_revision]);
    const cacheKey = JSON.stringify({ page, pageSize, search, customerName, dateField, dateFrom, dateTo, operationMode, standardsVersion,domesticRevision:domestic.revision });
    const cached = responseCache.get(cacheKey);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      return NextResponse.json(cached.payload, {
        headers: { "X-Finance-Cache": "HIT" }
      });
    }

    const sourceRows = await searchSourceContainerProfitRows({
      search, customerName, dateField, dateFrom, dateTo, operationMode, page, pageSize, domesticOrderIds:domestic.orderIds
    });
    const rows = await priceContainerRows(sourceRows, expenseStandards, forceRefresh);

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
