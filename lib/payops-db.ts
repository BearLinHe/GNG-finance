import { Pool, type PoolClient } from 'pg';
import { checkPayrollAccess, payopsConfigured, PayopsError } from './payops-access';
import { payopsAmount, payopsEligible, payopsStatuses, type PayopsPayrollPage, type PayopsReport, type PayopsStatement, type PayopsWeekStatus } from './payops';
import type { VehicleRange } from './oak-vehicle-accounting';

type Site = 'OAK' | 'SAV';
let pool: Pool | undefined;

export function departmentCodes(site: Site): string[] {
  if (site === 'SAV') return ['SAV'];
  const code = process.env.PAYOPS_OAK_DEPARTMENT;
  if (!code) return ['OAK', 'CA'];
  if (code !== 'OAK' && code !== 'CA') throw new PayopsError('OAK 部门代码配置无效', 503);
  return [code];
}

type Department = {id: string; code: string};

async function department(client: PoolClient, site: Site) {
  const departments = await client.query<{id: string; code: string}>(
    'select id::text, code from ops.departments where code = any($1::text[])', [departmentCodes(site)]);
  if (departments.rowCount !== 1) {
    throw new PayopsError(departments.rowCount ? 'PayOps 同时有 CA 和 OAK，请指定 OAK 部门代码' : `PayOps 未匹配 ${site} 部门`, 409);
  }
  return departments.rows[0];
}

async function queryReport(client: PoolClient, {id, code}: Department, start: string | null): Promise<PayopsReport> {
  const periods = (await client.query<VehicleRange>(`
    select distinct s.period_start::text as "dateFrom", s.period_end::text as "dateTo"
    from pay.payroll_statements s join ops.drivers d on d.id=s.driver_id
    where d.department_id=$1 order by 1 desc, 2 desc`, [id])).rows;
  const period = start ? periods.find(p => p.dateFrom === start) : periods[0];
  if (start && !period) throw new PayopsError('该部门没有所选工资周期，请刷新', 404);
  const report: PayopsReport = { department: code, departmentId: id, periods, period: period ?? null, statements: [] };
  if (!period) return report;
  if (periods.filter(p => p.dateFrom === period.dateFrom).length > 1) throw new PayopsError('同一工资周期存在不同结束日期，需核对', 409);

  // Use the stored statement (including frozen adjustments), not live trip sums.
  const {rows} = await client.query<Omit<PayopsStatement, keyof VehicleRange | 'amount'>>(`
    select s.id::text, s.driver_id::text as "driverId", d.full_name as name,
      lower(d.driver_type::text) as "payeeType", s.status::text, s.edited_after_verify as changed,
      s.trucks, s.total_pay::float8 as base, s.total_fuel_subsidy::float8 as fuel,
      s.total_weekend_subsidy::float8 as weekend, s.total_unload_subsidy::float8 as unload,
      s.total_attendance_subsidy::float8 as attendance, s.total_custom_fees::float8 as extra
    from pay.payroll_statements s join ops.drivers d on d.id=s.driver_id
    where d.department_id=$1 and s.period_start=$2::date and s.period_end=$3::date
    order by d.full_name, s.driver_id`, [id, period.dateFrom, period.dateTo]);
  report.statements = rows.map(row => {
    if (!Object.hasOwn(payopsStatuses, row.status) || !['driver','owner'].includes(row.payeeType) ||
        ![row.base,row.fuel,row.weekend,row.unload,row.attendance,row.extra].every(Number.isFinite)) {
      throw new PayopsError('PayOps 工资单字段不完整，暂无法核算', 502);
    }
    return { ...period, ...row, amount: payopsAmount(row) };
  });
  return report;
}

export async function withPayopsRead<T>(site: Site, start: string | null,
  read: (client: PoolClient, dept: Department, start: string | null) => Promise<T>) {
  if (!payopsConfigured()) throw new PayopsError(`${site} 尚未配置 PayOps 只读数据库连接`, 503);
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new PayopsError('周期无效');
  if (!pool) {
    const config = { connectionString: process.env.PAYOPS_DATABASE_URL, max: 2, idleTimeoutMillis: 10000,
      options: '-c default_transaction_read_only=on', enableChannelBinding: true,
      connectionTimeoutMillis: 6000, statement_timeout: 8000 };
    pool = new Pool(config);
    pool.on('error', () => console.error('PayOps idle connection failed'));
  }
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('begin isolation level repeatable read read only');
    const { rows } = await client.query<{transaction_read_only: string}>('show transaction_read_only');
    if (rows[0]?.transaction_read_only !== 'on') throw new PayopsError('PayOps 连接未启用只读，已停止查询', 503);
    return await read(client, await department(client, site), start);
  } finally {
    try { await client.query('rollback'); }
    catch { discard = true; }
    client.release(discard);
  }
}

export async function readPayops(site: Site, request: Request, start: string | null) {
  // Gate the payroll query itself, regardless of the URL's view or preview parameters.
  await checkPayrollAccess(request, site);
  return withPayopsRead(site, start, queryReport);
}

export async function readConfirmedPayroll(site: Site, request: Request, range: VehicleRange) {
  try {
    const {statements} = await readPayops(site, request, range.dateFrom);
    return statements.filter(s => payopsEligible(s) && s.dateFrom === range.dateFrom && s.dateTo === range.dateTo);
  } catch (error) {
    // Work weeks may not have payroll yet. Never send salary via an unprotected P&L.
    if (error instanceof PayopsError && [403,404].includes(error.status)) return [];
    throw error;
  }
}

export async function readPayrollPage(site: Site, request: Request, start: string | null): Promise<PayopsPayrollPage> {
  try {
    return await readPayops(site, request, start);
  } catch (error) {
    if (!(error instanceof PayopsError) || error.status !== 403) throw error;
    // The public workspace can show progress, never names, identifiers or wages.
    return withPayopsRead(site, start, async (client, dept) => {
      const { rows } = await client.query<PayopsWeekStatus>(`
        select s.period_start::text as "dateFrom", s.period_end::text as "dateTo",
          count(*) filter (where s.status='DRAFT')::int as "DRAFT",
          count(*) filter (where s.status='REVIEWED')::int as "REVIEWED",
          count(*) filter (where s.status='VERIFIED')::int as "VERIFIED",
          count(*) filter (where s.status='DONE')::int as "DONE"
        from pay.payroll_statements s join ops.drivers d on d.id=s.driver_id
        where d.department_id=$1 group by s.period_start, s.period_end order by 1, 2`, [dept.id]);
      return { weeks: rows };
    });
  }
}

export async function queryPayopsDrivers(client: PoolClient, dept: Department) {
  const result = await client.query<Pick<PayopsStatement, 'driverId' | 'name' | 'payeeType'>>(`
    select id::text as "driverId", trim(full_name) as name, lower(driver_type::text) as "payeeType"
    from ops.drivers
    where department_id=$1 and status='ACTIVE' and trim(full_name)<>''
    order by full_name, id`, [dept.id]);
  return result.rows;
}

export async function readPayopsDrivers(site: Site) {
  try {
    return await withPayopsRead(site, null, queryPayopsDrivers);
  } catch (error) {
    if (error instanceof PayopsError) throw error;
    throw new PayopsError(`${site} 的 PayOps 司机名单读取失败，请重试`, 503);
  }
}
