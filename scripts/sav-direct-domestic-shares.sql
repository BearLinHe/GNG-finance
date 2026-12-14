-- One confirmed sales row per SAV direct order. Invoices belong to the read-only
-- source database, so retain the matched identity and amount for revalidation.
create table if not exists sav_direct_domestic_shares (
  order_id integer primary key,
  container text not null check (length(trim(container)) > 0),
  pickup date not null,
  invoice_id integer not null unique,
  invoice text not null unique check (length(trim(invoice)) > 0),
  bill_cents integer not null,
  share_cents integer not null,
  source_file text not null,
  source_sheet text not null,
  source_row integer not null check (source_row > 1),
  source_sha text not null,
  confirmed_at timestamptz not null default now(),
  unique (source_sha, source_sheet, source_row),
  unique (container, pickup)
);

-- Preserve the original sales invoice when the source system has renumbered it.
-- Only an explicitly reviewed zero-dollar companion may accompany the billed invoice.
alter table sav_direct_domestic_shares
  add column if not exists source_invoice text check (length(trim(source_invoice)) > 0),
  add column if not exists zero_invoice_id integer check (zero_invoice_id <> invoice_id);
