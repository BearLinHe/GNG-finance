import { NextResponse } from 'next/server';
import { identifyPayrollDevice, payrollCookie } from '@/lib/payroll-device';

export function POST(request: Request) {
  const device = identifyPayrollDevice(request);
  if (!device) return NextResponse.json({error:'请在正式财务站查看工资'}, {status:403});
  const response = NextResponse.json({id:device.id}, {headers:{'Cache-Control':'private, no-store'}});
  response.cookies.set(payrollCookie, device.token, {
    httpOnly:true, secure:true, sameSite:'strict', path:'/', maxAge:30*86400
  });
  return response;
}
