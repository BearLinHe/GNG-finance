import { NextResponse } from "next/server";
import { listExpenseStandards, saveExpenseStandard } from "@/lib/system-db";
import { periodExpenseInput } from "@/lib/period-expense-input";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const category = new URL(request.url).searchParams.get("category");
    if (category !== "transport" && category !== "domestic") throw new Error("请选择车队或国内支出");
    return NextResponse.json({ rows: await listExpenseStandards({ category, standardKind: "monthly" }) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "读取失败" }, { status: 400 });
  }
}

export async function POST(request: Request) {
  try {
    return NextResponse.json({ standard: await saveExpenseStandard(periodExpenseInput(await request.json())) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "保存失败" }, { status: 400 });
  }
}
