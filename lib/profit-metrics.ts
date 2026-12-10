export const profitMetrics = ["nonAmazonPct", "netProfit"] as const;
export type ProfitMetric = typeof profitMetrics[number];
export const comparisons = { gt: "大于", gte: "大于等于", eq: "等于", lte: "小于等于", lt: "小于" };
export type Comparison = keyof typeof comparisons;
type Threshold = { op: Comparison; value: string };
export type ProfitMetricQuery = Record<ProfitMetric, Threshold> & {
  sort: ProfitMetric | null;
  dir: "asc" | "desc";
};
type Values = Record<ProfitMetric, number | null>;

export const defaultProfitMetricQuery: ProfitMetricQuery = {
  nonAmazonPct: { op: "gte", value: "" },
  netProfit: { op: "lt", value: "" },
  sort: null,
  dir: "asc"
};

function numericValue(value: string) {
  const n = Number(value);
  return value.trim() !== "" && Number.isFinite(n) ? n : null;
}

export function readProfitMetricQuery(params: URLSearchParams): ProfitMetricQuery {
  function threshold(metric: ProfitMetric): Threshold {
    const op = params.get(metric + "Op");
    const value = params.get(metric) ?? "";
    return {
      op: op && Object.hasOwn(comparisons, op) ? op as Comparison : defaultProfitMetricQuery[metric].op,
      value: numericValue(value) === null ? "" : value
    };
  }
  const sort = params.get("metricSort");
  return {
    nonAmazonPct: threshold("nonAmazonPct"), netProfit: threshold("netProfit"),
    sort: sort === "nonAmazonPct" || sort === "netProfit" ? sort : null,
    dir: params.get("metricDir") === "desc" ? "desc" : "asc"
  };
}

export function writeProfitMetricQuery(params: URLSearchParams, query: ProfitMetricQuery) {
  for (const metric of profitMetrics) {
    if (numericValue(query[metric].value) !== null) {
      params.set(metric, query[metric].value);
      params.set(metric + "Op", query[metric].op);
    } else {
      params.delete(metric);
      params.delete(metric + "Op");
    }
  }
  if (query.sort) {
    params.set("metricSort", query.sort);
    params.set("metricDir", query.dir);
  } else {
    params.delete("metricSort");
    params.delete("metricDir");
  }
}

export function hasProfitMetricQuery(query: ProfitMetricQuery) {
  return query.sort !== null || profitMetrics.some(metric => numericValue(query[metric].value) !== null);
}

function matches(actual: number | null, op: Comparison, value: number) {
  if (actual === null) return false;
  switch (op) {
    case "lt": return actual < value;
    case "lte": return actual <= value;
    case "eq": return actual === value;
    case "gte": return actual >= value;
    case "gt": return actual > value;
  }
}

export function applyProfitMetrics<T>(rows: T[], query: ProfitMetricQuery, values: (row: T) => Values): T[] {
  if (!hasProfitMetricQuery(query)) return rows;
  const filters = profitMetrics.flatMap(metric => {
    const {op, value} = query[metric];
    const threshold = numericValue(value);
    return threshold === null ? [] : [{metric, op, threshold}];
  });
  const result = rows.map(row => ({row, metrics: values(row)}))
    .filter(({metrics}) => filters.every(f => matches(metrics[f.metric], f.op, f.threshold)));
  const sort = query.sort;
  if (sort) {
    result.sort((a, b) => {
      const left = a.metrics[sort], right = b.metrics[sort];
      if (left === right) return 0;
      if (left === null) return 1;
      if (right === null) return -1;
      return query.dir === "asc" ? left - right : right - left;
    });
  }
  return result.map(item => item.row);
}
