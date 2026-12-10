// Income and balance use the same currency, in integer cents.
export type MarginRow = { nonAmazonPct: number | null; income: number | null; balance: number | null };

export function analyzeProfitMargins(rows: readonly MarginRow[]) {
  const groups = Array.from({length: 10}, (_, i) => ({
    from: i * 10, to: (i + 1) * 10, count: 0, income: 0, profit: 0
  }));
  const excluded = {pending: 0, nonPositiveIncome: 0, unknownShare: 0};
  let totalIncome = 0, totalProfit = 0, plotted = 0;
  for (const {income, balance, nonAmazonPct: pct} of rows) {
    if (income === null || balance === null) { excluded.pending++; continue; }
    totalIncome += income;
    totalProfit += balance;
    if (income <= 0) { excluded.nonPositiveIncome++; continue; }
    if (pct === null || !Number.isFinite(pct) || pct < 0 || pct > 100) { excluded.unknownShare++; continue; }
    const group = groups[Math.min(9, Math.floor(pct / 10))];
    group.count++;
    group.income += income;
    group.profit += balance;
    plotted++;
  }
  return {
    settledCount: rows.length - excluded.pending, settledIncome: totalIncome,
    settledProfit: rows.length > excluded.pending ? totalProfit : null,
    margin: totalIncome > 0 ? 100 * totalProfit / totalIncome : null,
    plotted, excluded, count: rows.length,
    groups: groups.map(g => ({...g, margin: g.count ? 100 * g.profit / g.income : null}))
  };
}

export function marginAxis(margins: number[]) {
  const low = Math.min(0, ...margins), high = Math.max(0, ...margins);
  const rough = (high - low || 10) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find(n => n * magnitude >= rough) ?? 10) * magnitude;
  const start = Math.floor(low / step), end = Math.max(start + 1, Math.ceil(high / step));
  return Array.from({length: end - start + 1}, (_, i) => (start + i) * step);
}
