-- SAV orders live in a separate, read-only database. Recheck their identity when reading a cost.
create table if not exists sav_direct_confirmed_bases (
  order_id integer primary key,
  container text not null check (length(trim(container)) > 0),
  pickup date not null,
  points text[] not null,
  postcodes text[] not null,
  point text not null check (length(trim(point)) > 0),
  rate_start date not null,
  delivery_cents integer not null check (delivery_cents > 0),
  total_cents integer not null check (total_cents = round((delivery_cents::numeric + 30000) * 1.30)),
  basis text not null check (length(trim(basis)) > 0),
  source_file text not null,
  source_sheet text not null,
  source_row integer not null check (source_row > 0),
  source_sha text not null,
  transfer_row integer check (transfer_row = source_row),
  confirmed_at timestamptz not null default now(),
  unique (container, pickup)
);

-- Workbook-backed rates retain the original formula check. A manually confirmed
-- final price has no delivery component, transfer or workbook row.
alter table sav_direct_confirmed_bases
  add column if not exists fixed_cents integer constraint sav_direct_price_source check (
    (fixed_cents is null and delivery_cents is not null
      and source_file is not null and source_sheet is not null and source_row is not null)
    or
    (fixed_cents is not null and fixed_cents > 0 and total_cents = fixed_cents
      and delivery_cents is null and transfer_row is null
      and source_file is null and source_sheet is null and source_row is null)
  ),
  alter column delivery_cents drop not null,
  alter column source_file drop not null,
  alter column source_sheet drop not null,
  alter column source_row drop not null;
