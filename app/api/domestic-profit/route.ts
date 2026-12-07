import {NextResponse} from "next/server";
import {parseSalesInput} from "@/lib/domestic-profit";
import {previewDomestic,recentDomesticEntries,saveDomestic} from "@/lib/domestic-profit-db";
export const dynamic="force-dynamic";
const fail=(e:unknown,status=400)=>NextResponse.json({error:e instanceof Error?e.message:"国内分成处理失败"},{status});
export async function GET(){
  try{return NextResponse.json({rows:await recentDomesticEntries()});}catch(e){return fail(e,500);}
}
export async function POST(req:Request){
  try{return NextResponse.json({rows:await previewDomestic(parseSalesInput(await req.json()))});}catch(e){return fail(e);}
}
export async function PUT(req:Request){
  const site=req.headers.get("sec-fetch-site");
  if((site&&site!=="same-origin")||!req.headers.get("content-type")?.includes("application/json"))
    return fail(new Error("请在本站导入预览中确认"),403);
  try{const body=await req.json();return NextResponse.json({saved:await saveDomestic(parseSalesInput(body.tab),body.selected,body.allowNegative===true)});}
  catch(e){return fail(e);}
}
