import { createHash, randomBytes } from 'node:crypto';
import { withSystemClient } from './system-db';

export const payrollCookie = '__Host-gng-payroll';
const financeHost = 'gng-finance.vercel.app';

export function productionPayroll(request: Request) {
  return process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production' &&
    request.headers.get('host') === financeHost;
}

function browserToken(request: Request) {
  const token = request.headers.get('cookie')?.split(/;\s*/).find(s => s.startsWith(payrollCookie + '='))?.slice(payrollCookie.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

// The displayed ID is not a credential. Only a finance administrator can
// allowlist it, and requests must present the original HttpOnly cookie.
function deviceId(token: string) {
  return createHash('sha256').update('finance-payroll:' + token).digest('hex').slice(0,32);
}

export function identifyPayrollDevice(request: Request) {
  if (!productionPayroll(request) || request.headers.get('origin') !== 'https://' + financeHost ||
      request.headers.get('sec-fetch-site') !== 'same-origin') return null;
  const token = browserToken(request) ?? randomBytes(32).toString('hex');
  return { token, id: deviceId(token) };
}

export async function payrollDeviceAllowed(request: Request) {
  const token = browserToken(request);
  if (!token || !productionPayroll(request) || request.headers.get('sec-fetch-site') === 'cross-site') return false;
  return withSystemClient(async client => {
    const result = await client.query(`select 1 from public.finance_payroll_devices
      where device_id=$1 and expires_at>now()`, [deviceId(token)]);
    return result.rowCount === 1;
  }).catch(() => false);
}
