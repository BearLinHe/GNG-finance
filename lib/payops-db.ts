import { timingSafeEqual } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { payopsAmount, payopsStatuses, type PayopsReport, type PayopsStatement } from './payops';
import type { VehicleRange } from './oak-vehicle-accounting';

type Site = 'OAK' | 'SAV';
let pool: Pool | undefined;
export class PayopsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// The finance UI has public routes. Neither payroll data nor the source database
// credentials are public; a key for one fleet never selects the other fleet.
export function payopsConfigured(site: Site) {
  const key = process.env[`PAYOPS_${site}_ACCESS_KEY`];
  return !!process.env.PAYOPS_DATABASE_URL && !!key && /^[!-~]{24,200}$/.test(key);
}

export function checkPayopsAccess(site: Site, authorization: string | null) {
  if (!payopsConfigured(site)) {
    throw new PayopsError(`${site} 尚未配置 PayOps 只读连接或工资访问码`, 503);
  }
  const supplied = Buffer.from(authorization ?? '');
  const expected = Buffer.from('Bearer ' + process.env[`PAYOPS_${site}_ACCESS_KEY`]);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    throw new PayopsError(authorization ? '工资访问码不正确' : '请输入工资访问码', 401);
  }
}

export function departmentCodes(site: Site): string[] {
  if (site === 'SAV') return ['SAV'];
  const code = process.env.PAYOPS_OAK_DEPARTMENT;
  if (!code) return ['OAK', 'CA'];
  if (code !== 'OAK' && code !== 'CA') throw new PayopsError('OAK 部门代码配置无效', 503);
  return [code];
}

async function queryReport(client: PoolClient, site: Site, start: string | null): Promise<PayopsReport> {
  const departments = await client.query<{id: string; code: string}>(
    'select id::text, code from ops.departments where code = any($1::text[])', [departmentCodes(site)]);
  if (departments.rowCount !== 1) {
    throw new PayopsError(departments.rowCount ? 'PayOps 同时有 CA 和 OAK，请指定 OAK 部门代码' : `PayOps 未匹配 ${site} 部门`, 409);
  }
  const {id, code} = departments.rows[0];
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

export async function readPayops(site: Site, authorization: string | null, start: string | null) {
  checkPayopsAccess(site, authorization);
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new PayopsError('工资周期无效');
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
    return await queryReport(client, site, start);
  } finally {
    try { await client.query('rollback'); }
    catch { discard = true; }
    client.release(discard);
  }
}
