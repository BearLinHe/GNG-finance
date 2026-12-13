export const freightAccounts: Record<string, string> = {
  "107.2.1.1": "提还柜", "107.2.1.2": "卡派", "107.2.2.1": "自提"
};

export type FreightLine = { ref: string; container: string; basis: string; cents: number; point?: string };
export type FreightByStandard = Record<number, FreightLine[]>;

// An import is one immutable-in-use snapshot per financial period and account.
// Pending charges have no order key, so cannot leak into any container's profit.
export const freightTableSql = `create table if not exists warehouse_freight_actuals (
  period_start date not null, period_end date not null, account_code text not null,
  total_cents bigint not null check(total_cents >= 0),
  by_order jsonb not null, pending jsonb not null, revision text not null,
  primary key (period_start, period_end, account_code)
);
alter table warehouse_freight_actuals add column if not exists period_only jsonb not null default '[]'::jsonb`;
