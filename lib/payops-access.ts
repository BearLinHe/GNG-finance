import { localAssistantRequest } from './finance-assistant';

export class PayopsError extends Error {
  constructor(message: string, readonly status = 400, readonly workspace?: string) { super(message); }
}

export function payopsConfigured() {
  return Boolean(process.env.PAYOPS_DATABASE_URL?.trim());
}

// Standard Vercel protection can cover the deployment URL but not the public
// production alias. Probe the non-data endpoint without the visitor's cookies.
export async function checkPayopsAccess(request: Request, site: 'OAK' | 'SAV') {
  if (!payopsConfigured()) throw new PayopsError(`${site} 尚未配置 PayOps 只读数据库连接`, 503);
  const { VERCEL, VERCEL_URL, VERCEL_PROJECT_PRODUCTION_URL } = process.env;
  const host = request.headers.get('host');
  if (VERCEL !== '1') {
    if (localAssistantRequest(request, process.env.NODE_ENV === 'development')) return;
    throw new PayopsError('请从受保护的财务站打开工资单', 403);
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
  const work = new URL(request.url).searchParams.get('view') === 'work';
  const workspace = `https://${VERCEL_URL}/?module=${site.toLowerCase()}-transport&${work ? 'oakView=income&payops=work' : 'oakView=labor&payops=1'}`;
  throw new PayopsError('请从受保护的财务站打开工资单', 403, workspace);
}
