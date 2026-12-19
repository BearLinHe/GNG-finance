// Keep the legacy table names. PostgreSQL resolves all dependencies (including
// sequences and foreign keys) in the transport ledger's own schema.
export function appendTransportSchema(schemaQuery: (sql: string) => void) {
  schemaQuery(`
    create table if not exists oak_driver_imports (
      id bigserial primary key,
      file_hash varchar(64) not null unique,
      file_name varchar(255) not null,
      created_at timestamptz not null default now()
    )
  `);
  schemaQuery("alter table oak_driver_imports add column if not exists period_from date");
  schemaQuery("alter table oak_driver_imports add column if not exists period_to date");
  // The income list can retire a workbook without breaking historic accounting references.
  schemaQuery("alter table oak_driver_imports add column if not exists income_archived_at timestamptz");
  schemaQuery(`
    create table if not exists oak_driver_tasks (
      id bigserial primary key,
      import_id bigint not null references oak_driver_imports(id) on delete cascade,
      sheet_name varchar(120) not null,
      section varchar(30) not null,
      source_row integer not null,
      driver_name varchar(120) not null,
      work_date date not null,
      reference text,
      nature text,
      from_location text,
      to_location text,
      miles numeric(12, 2),
      notes text,
      raw_cells jsonb not null default '{}'::jsonb,
      unique (import_id, sheet_name, section, source_row)
    )
  `);
  schemaQuery("create index if not exists idx_oak_driver_tasks_date_driver on oak_driver_tasks(work_date, driver_name)");
  schemaQuery("create index if not exists idx_oak_driver_tasks_import on oak_driver_tasks(import_id)");
  schemaQuery("alter table oak_driver_tasks add column if not exists payee_type varchar(20) check(payee_type in ('driver','owner'))");
  schemaQuery(`
    create table if not exists oak_income_rules (
      id bigserial primary key,
      name varchar(120) not null,
      work_label varchar(120) not null,
      from_location varchar(100), to_location varchar(100),
      amount numeric(12, 2) not null check (amount >= 0),
      billing_basis varchar(20) not null check (billing_basis in ('segment', 'trip')),
      valid_from date, valid_to date,
      active boolean not null default true,
      updated_at timestamptz not null default now(),
      check (valid_from is null or valid_to is null or valid_from <= valid_to)
    )
  `);
  schemaQuery(`
    create table if not exists oak_task_income_reviews (
      task_id bigint primary key references oak_driver_tasks(id) on delete cascade,
      mode varchar(20) not null check (mode in ('label', 'manual', 'included')),
      work_label varchar(120), amount numeric(12, 2) check (amount >= 0),
      included_task_id bigint references oak_driver_tasks(id) on delete cascade,
      note varchar(1000) not null default '',
      updated_at timestamptz not null default now(),
      check ((mode = 'manual' and amount is not null and included_task_id is null)
        or (mode = 'included' and amount is null and included_task_id is not null and included_task_id <> task_id)
        or (mode = 'label' and work_label is not null and amount is null and included_task_id is null))
    )
  `);
  schemaQuery("create index if not exists idx_oak_income_reviews_anchor on oak_task_income_reviews(included_task_id)");
  schemaQuery(`create table if not exists oak_payops_work_prices (
    trip_id bigint primary key, source_key text not null, amount numeric(12,2) check(amount >= 0),
    note varchar(1000) not null, version integer not null, updated_at timestamptz not null default now()
  )`);
  schemaQuery(`create table if not exists oak_payops_work_postings (
    week_start date not null, driver_id bigint not null, trip_ids bigint[] not null,
    snapshot jsonb not null, confirmed_at timestamptz not null default now(),
    primary key (week_start, driver_id)
  )`);
  schemaQuery(`create table if not exists oak_weekly_settlements (
    id bigserial primary key, subject varchar(120) not null, week_start date not null, week_end date not null,
    payee_name varchar(150) not null, payee_type varchar(20) not null check(payee_type in ('driver','owner')),
    base_amount numeric(12,2) not null check(base_amount >= 0), adjustments jsonb not null default '[]',
    total_amount numeric(12,2) not null check(total_amount >= 0), note varchar(1000) not null,
    status varchar(20) not null default 'draft' check(status in ('draft','confirmed')),
    snapshot jsonb not null, source_hash varchar(64) not null, confirmed_at timestamptz,
    updated_at timestamptz not null default now(), unique(subject,week_start),
    check(extract(dow from week_start)=6 and week_end=week_start+6)
  )`);
  schemaQuery(`create table if not exists oak_settlement_tasks (
    settlement_id bigint not null references oak_weekly_settlements(id) on delete cascade,
    task_id bigint not null unique references oak_driver_tasks(id) on delete restrict,
    primary key(settlement_id,task_id)
  )`);
  schemaQuery(`create table if not exists oak_settlement_payments (
    id bigserial primary key, settlement_id bigint not null references oak_weekly_settlements(id) on delete restrict,
    amount numeric(12,2) not null check(amount>0), payment_date date not null, reference varchar(200) not null,
    note varchar(1000) not null default '', voided_at timestamptz, void_reason varchar(1000),
    created_at timestamptz not null default now()
  )`);
  schemaQuery("create index if not exists idx_oak_settlement_payments_parent on oak_settlement_payments(settlement_id)");
  schemaQuery(`create table if not exists oak_workflow_audit (
    id bigserial primary key, entity_kind varchar(30) not null, entity_id bigint not null,
    event varchar(60) not null, details jsonb not null default '{}', created_at timestamptz not null default now()
  )`);
  schemaQuery("create index if not exists idx_oak_workflow_audit_entity on oak_workflow_audit(entity_kind,entity_id,id)");
  schemaQuery(`create table if not exists oak_period_cost_reviews (
    id bigserial primary key, subject varchar(120) not null, date_from date not null, date_to date not null,
    import_id bigint not null default 0 check(import_id >= 0),
    payee_type varchar(20) not null check(payee_type in ('driver','owner')),
    labor_mode varchar(20) not null check(labor_mode in ('settlements','manual')),
    labor_amount numeric(12,2) check(labor_amount >= 0), expenses jsonb not null default '[]',
    note varchar(1000) not null, task_hash varchar(64) not null, task_ids jsonb not null,
    version integer not null default 1, updated_at timestamptz not null default now(),
    unique(subject,date_from,date_to,import_id), check(date_from <= date_to),
    check((labor_mode='manual' and labor_amount is not null) or (labor_mode='settlements' and labor_amount is null))
  )`);
  schemaQuery(`create table if not exists oak_vehicles (
    id varchar(60) primary key, vehicle_number varchar(30), driver_name varchar(120) not null,
    aliases jsonb not null default '[]', version integer not null default 1,
    updated_at timestamptz not null default now(), unique(vehicle_number)
  )`);
  schemaQuery(`create table if not exists oak_vehicle_driver_history (
    id bigserial primary key, vehicle_id varchar(60) not null references oak_vehicles(id),
    driver_name varchar(120) not null, effective_date date not null,
    version integer not null default 1, updated_at timestamptz not null default now(),
    unique(vehicle_id,effective_date), check(effective_date <> 'infinity'::date)
  )`);
  schemaQuery(`create table if not exists oak_vehicle_accounting (
    id bigserial primary key, vehicle_id varchar(60) not null references oak_vehicles(id),
    date_from date not null, date_to date not null, payee_type varchar(20) not null check(payee_type in ('driver','owner')),
    entries jsonb not null, other_expenses jsonb not null default '[]', note varchar(1000) not null default '',
    source_hash varchar(64) not null, task_ids jsonb not null,
    version integer not null default 1, updated_at timestamptz not null default now(),
    unique(vehicle_id,date_from,date_to), check(date_from<=date_to)
  )`);
  schemaQuery("alter table oak_vehicle_accounting add column if not exists amounts_migrated boolean not null default false");
  schemaQuery(`create table if not exists oak_vehicle_amounts (
    id bigserial primary key, vehicle_id varchar(60) not null references oak_vehicles(id),
    category varchar(20) not null check(category in ('maintenance','labor','insurance','income','fuel','other')),
    date_from date not null,date_to date not null,amount numeric(12,2) not null check(amount>=0),
    payee_type varchar(20) check(payee_type in ('driver','owner')),note varchar(1000) not null default '',
    request_key varchar(80) not null unique,version integer not null default 1,
    source_review_id bigint references oak_vehicle_accounting(id) on delete set null,source_field varchar(20),
    voided_at timestamptz,updated_at timestamptz not null default now(),
    unique(source_review_id,source_field),check(date_from<=date_to),check(category<>'labor' or payee_type is not null)
  )`);
  schemaQuery("create index if not exists idx_oak_vehicle_amounts_range on oak_vehicle_amounts(vehicle_id,category,date_from,date_to) where voided_at is null");
  schemaQuery("alter table oak_vehicle_amounts add column if not exists payroll_source jsonb");
  schemaQuery(`insert into oak_vehicle_amounts(vehicle_id,category,date_from,date_to,amount,payee_type,note,request_key,source_review_id,source_field)
    select a.vehicle_id,e.key,a.date_from,a.date_to,(e.value->>'amount')::numeric,
      case when e.key='labor' then a.payee_type end,a.note,'review-'||a.id||'-'||e.key,a.id,e.key
    from oak_vehicle_accounting a cross join lateral jsonb_each(a.entries) e
    where not a.amounts_migrated and e.value->>'mode'='manual' and jsonb_typeof(e.value->'amount')='number'
    on conflict do nothing`);
  schemaQuery(`insert into oak_vehicle_amounts(vehicle_id,category,date_from,date_to,amount,note,request_key,source_review_id,source_field)
    select a.vehicle_id,'other',a.date_from,a.date_to,(select sum((e->>'amount')::numeric) from jsonb_array_elements(a.other_expenses) e),
      a.note,'review-'||a.id||'-other',a.id,'other' from oak_vehicle_accounting a
    where not a.amounts_migrated and jsonb_array_length(a.other_expenses)>0 on conflict do nothing`);
  schemaQuery("update oak_vehicle_accounting set amounts_migrated=true where not amounts_migrated");
}
