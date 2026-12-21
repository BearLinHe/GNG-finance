import { localAssistantRequest } from './finance-assistant';
import { payrollDeviceAllowed, productionPayroll } from './payroll-device';

export class PayopsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function payopsConfigured() {
  return Boolean(process.env.PAYOPS_DATABASE_URL?.trim());
}

// Standard Vercel protection can cover the deployment URL but not the public
// production alias. Probe the non-data endpoint without the visitor's cookies.
export async function checkPayrollAccess(request: Request, site: 'OAK' | 'SAV') {
  const { VERCEL, VERCEL_URL, VERCEL_PROJECT_PRODUCTION_URL } = process.env;
  const host = request.headers.get('host');
  if (VERCEL !== '1') {
    if (localAssistantRequest(request, process.env.NODE_ENV === 'development')) return;
    throw new PayopsError('请从受保护的财务站打开工资单', 403);
  }
  if (productionPayroll(request)) {
    if (await payrollDeviceAllowed(request)) return;
    throw new PayopsError('此浏览器尚未获准查看工资金额', 403);
  }
  if (!VERCEL_URL || !/^[a-z0-9-]+\.vercel\.app$/.test(VERCEL_URL)) {
    throw new PayopsError('无法识别财务站部署地址', 503);
  }
  if (host === VERCEL_URL || (host && host === VERCEL_PROJECT_PRODUCTION_URL)) {
    const path = site === 'OAK' ? '/api/oak-payops' : '/api/sav-transport/payops';
    const probe = await fetch(`https://${host}${path}?check=1`, {
      method: 'HEAD', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(4000)
    }).catch(() => null);
    if (probe && [302, 307].includes(probe.status) &&
        probe.headers.get('location')?.startsWith('https://vercel.com/sso-api?')) return;
  }
  if (host === VERCEL_URL) throw new PayopsError('未能确认 Vercel 站点保护，请检查部署设置后重试', 403);
  throw new PayopsError('此浏览器尚未获准查看工资金额', 403);
}
