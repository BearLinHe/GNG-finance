import {NextResponse} from "next/server";
import {listOakDirectQuotes,recentDirectCosts} from "@/lib/direct-cost-db";

export const dynamic="force-dynamic";
export async function GET(){
  try{
    const [rates,rows]=await Promise.all([listOakDirectQuotes(),recentDirectCosts()]);
    return NextResponse.json({rates,rows});
  }catch(e){return NextResponse.json({error:e instanceof Error?e.message:"直送报价读取失败"},{status:500});}
}
// Older open tabs must not reintroduce the superseded sales-workbook pricing.
export const POST=()=>NextResponse.json({error:"直送基础成本已改为按目的仓标准匹配，不再导入销售表成本。请刷新页面。"},{status:409});
export const PUT=POST;
