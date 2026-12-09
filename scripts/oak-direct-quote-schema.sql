create table if not exists oak_direct_quote_sheets (
  version text primary key, source text not null, starts_on date not null unique,
  gate_cents integer not null check(gate_cents>=0), dray_cents integer not null check(dray_cents>=0),
  chassis_cents integer not null check(chassis_cents>=0), storage_cents integer not null check(storage_cents>=0),
  markup_percent integer not null check(markup_percent between 0 and 1000)
);
create table if not exists oak_direct_quote_rates (
  version text not null references oak_direct_quote_sheets(version), destination text not null,
  trip_cents integer not null check(trip_cents>0), primary key(version,destination)
);
create table if not exists oak_direct_quote_applications (
  order_id integer primary key references oak_direct_container_cost(order_id),
  version text not null, destination text not null, prior_cents bigint not null,
  applied_at timestamptz not null default now(),
  foreign key(version,destination) references oak_direct_quote_rates(version,destination)
);
