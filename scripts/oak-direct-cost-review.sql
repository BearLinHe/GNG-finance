alter table if exists oak_direct_container_cost
  add column if not exists before_unload boolean not null default false,
  add column if not exists reviewed_fees jsonb;

-- Review decisions only: these rows have no order_id and are never cost entries.
create table if not exists oak_non_container_direct_cost (
  source_file text not null,
  source_sheet text not null,
  source_row integer not null,
  invoice text not null,
  container text not null,
  cents bigint not null,
  reviewed_at timestamptz not null default now(),
  primary key (source_file, source_sheet, invoice, container)
);
