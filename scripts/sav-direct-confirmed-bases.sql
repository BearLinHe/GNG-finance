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
