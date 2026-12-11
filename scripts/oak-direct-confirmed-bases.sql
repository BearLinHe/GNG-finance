-- Order-specific, all-in prices. Keep the imported sales amounts and actual destinations intact.
create table if not exists oak_direct_confirmed_bases (
  order_id integer primary key references oak_direct_container_cost(order_id),
  container text not null check (length(trim(container)) > 0),
  destination text not null check (length(trim(destination)) > 0),
  cents integer not null check (cents > 0),
  basis text not null check (length(trim(basis)) > 0),
  confirmed_at timestamptz not null default now()
);
