// Finance admin only: node --env-file=.env.local scripts/payroll-device.mjs allow|revoke <browser-id>
import pg from 'pg';

const [action, id] = process.argv.slice(2);
if (!['allow','revoke'].includes(action) || !/^[a-f0-9]{32}$/.test(id ?? '')) {
  throw new Error('请指定 allow 或 revoke 及财务页面显示的 32 位浏览器编号');
}
const connectionString = process.env.SYSTEM_DATABASE_URL;
if (!connectionString || connectionString === process.env.PAYOPS_DATABASE_URL) throw new Error('请配置财务数据库');
const client = new pg.Client({connectionString, ssl:{rejectUnauthorized:true}, connectionTimeoutMillis:8000});
try {
  await client.connect();
  const {rows} = await client.query("select to_regclass('public.oak_vehicles') is not null as finance");
  if (!rows[0].finance) throw new Error('不是财务数据库');
  if (action === 'allow') {
    await client.query(`create table if not exists public.finance_payroll_devices (
      device_id text primary key, expires_at timestamptz not null)`);
    const result = await client.query(`insert into public.finance_payroll_devices (device_id,expires_at)
      values ($1,now() + interval '30 days')
      on conflict (device_id) do update set expires_at=excluded.expires_at returning expires_at`,[id]);
    console.log('工资只读权限有效至', result.rows[0].expires_at);
  } else {
    const result = await client.query('delete from public.finance_payroll_devices where device_id=$1',[id]);
    console.log('已撤销',result.rowCount,'个浏览器的工资权限');
  }
} catch (error) {
  console.error('财务浏览器授权操作失败',error.code ?? '');
  process.exitCode = 1;
} finally {
  await client.end();
}
