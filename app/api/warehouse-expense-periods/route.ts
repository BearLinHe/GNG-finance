import { NextResponse } from "next/server";
import { listExpenseStandards, saveWarehousePeriod } from "@/lib/system-db";
import { parseWarehouseWorkbook } from "@/lib/warehouse-expense-import";

export const dynamic = "force-dynamic";
const errorResponse = (err: unknown, status = 400) =>
  NextResponse.json({ error: err instanceof Error ? err.message : "读取仓库支出失败" }, { status });

export async function GET() {
  try {
    const standards = await listExpenseStandards({ category: "warehouse", standardKind: "monthly" });
    return NextResponse.json({ rows: standards.filter(s => s.account_code).map(s => ({
      code: s.account_code, amount: s.amount, start: s.period_start, end: s.period_end,
      freightTotalCents:s.freight_total_cents, pending:s.freight_pending
    })) });
  } catch (err) { return errorResponse(err, 500); }
}

// Preview does not connect to the accounting database.
export async function POST(request: Request) {
  try {
    const file = (await request.formData()).get("file");
    if (!file || typeof file === "string" || !/\.xlsx$/i.test(file.name)) throw new Error("请选择 .xlsx 格式的损益表");
    if (file.size > 4 * 1024 * 1024) throw new Error("文件超过 4 MB，请仅保留损益汇总表后上传");
    return NextResponse.json(await parseWarehouseWorkbook(Buffer.from(await file.arrayBuffer()), file.name));
  } catch (err) { return errorResponse(err); }
}

export async function PUT(request: Request) {
  try {
    const { period, changes, source } = await request.json();
    await saveWarehousePeriod(period, changes, typeof source === "string" && source ? source.slice(0, 200) : "手工录入");
    return NextResponse.json({ saved: true });
  } catch (err) { return errorResponse(err); }
}
