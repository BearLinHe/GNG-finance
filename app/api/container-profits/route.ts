import { NextResponse } from "next/server";
import { priceContainerRows } from "@/lib/container-profit-rows";
import { oakExportRow, type OakExportSource } from "@/lib/container-profit-export";
import { domesticLedgerScope } from "@/lib/domestic-profit-db";
import { applyProfitMetrics, hasProfitMetricQuery, readProfitMetricQuery } from "@/lib/profit-metrics";
import { createAsyncReadCache } from "@/lib/async-read-cache";
import { readOakNonAmazonPcts, searchContainerProfitCandidates, searchSourceContainerProfitRows } from "@/lib/source-db";
import { listExpenseStandards } from "@/lib/system-db";

export const dynamic = "force-dynamic";

type ProfitResponse = {
  rows: OakExportSource[];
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
type MetricRow = { sourceOrderId: number; netProfit: number | null; nonAmazonPct: number | null };
const metricCache = createAsyncReadCache<MetricRow[]>({ ttlMs: CACHE_TTL_MS, maxEntries: 8 });

async function priceMetrics(scope: Parameters<typeof searchContainerProfitCandidates>[0],
  standards: Awaited<ReturnType<typeof listExpenseStandards>>, needProfit: boolean, needPct: boolean, refresh: boolean) {
  const candidates = await searchContainerProfitCandidates(scope, needProfit);
  const shares = needPct ? await readOakNonAmazonPcts(candidates.map(row => row.sourceOrderId)) : new Map();
  const metrics: MetricRow[] = [];
  // Discard each batch's detailed expense lines once its net values have been recorded.
  for (let offset = 0; offset < candidates.length; offset += 300) {
    const batch = candidates.slice(offset, offset + 300);
    const profits = needProfit ? await priceContainerRows(batch, standards, refresh && offset === 0) : null;
    batch.forEach(({sourceOrderId}, i) => metrics.push({
      sourceOrderId, netProfit: profits?.[i].netProfit ?? null, nonAmazonPct: shares.get(sourceOrderId) ?? null
    }));
  }
  return metrics;
}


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
    const exportPage = url.searchParams.get("view") === "export";
    const respond = (data:ProfitResponse, cache:string) => NextResponse.json(exportPage ?
      {rows:data.rows.map(oakExportRow),totalCount:data.totalCount} : data, {headers:{"X-Finance-Cache":cache}});
    const [expenseStandards,domestic] = await Promise.all([listExpenseStandards(),domesticLedgerScope()]);
    const standardsVersion = expenseStandards.map(s => [s.id, s.updated_at, s.freight_revision]);
    const metrics = readProfitMetricQuery(url.searchParams);
    const scope = { search, customerName, dateField, dateFrom, dateTo, operationMode, domesticOrderIds: domestic.orderIds };
    const scopeKey = JSON.stringify({ search, customerName, dateField, dateFrom, dateTo, operationMode, standardsVersion, domesticRevision: domestic.revision });
    const cacheKey = JSON.stringify({ page, pageSize, scopeKey, metrics });
    const cached = responseCache.get(cacheKey);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      return respond(cached.payload,"HIT");
    }

    let sourceRows: Awaited<ReturnType<typeof searchSourceContainerProfitRows>>;
    let totalCount: number;
    if (hasProfitMetricQuery(metrics)) {
      const needProfit = metrics.sort === "netProfit" || metrics.netProfit.value !== "";
      const needPct = metrics.sort === "nonAmazonPct" || metrics.nonAmazonPct.value !== "";
      const index = await metricCache.read(JSON.stringify([scopeKey, needProfit, needPct]),
        () => priceMetrics(scope, expenseStandards, needProfit, needPct, forceRefresh), forceRefresh);
      const matches = applyProfitMetrics(index, metrics, row => row);
      totalCount = matches.length;
      const pageIds = matches.slice((page - 1) * pageSize, page * pageSize).map(row => row.sourceOrderId);
      const details = pageIds.length ? await searchSourceContainerProfitRows({
        ...scope, orderIds: pageIds, page: 1, pageSize
      }) : [];
      const byId = new Map(details.map(row => [row.sourceOrderId, row]));
      sourceRows = pageIds.flatMap(id => byId.get(id) ?? []);
    } else {
      sourceRows = await searchSourceContainerProfitRows({ ...scope, page, pageSize });
      totalCount = sourceRows[0]?.totalCount ?? 0;
    }
    const [priced, shares] = await Promise.all([
      priceContainerRows(sourceRows, expenseStandards, forceRefresh),
      readOakNonAmazonPcts(sourceRows.map(row => row.sourceOrderId))
    ]);
    const rows = priced.map(row => ({ ...row, nonAmazonPct: shares.get(row.sourceOrderId) ?? null }));

    const payload = {
      rows,
      totalCount,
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

    return respond(payload,"MISS");
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取单柜盈亏失败" },
      { status: 500 }
    );
  }
}
