import {NextResponse} from "next/server";
import {parseSalesInput} from "@/lib/domestic-profit";
import {previewDirectCosts,recentDirectCosts,saveDirectCosts} from "@/lib/direct-cost-db";
export const dynamic="force-dynamic";
const fail=(e:unknown,status=400)=>NextResponse.json({error:e instanceof Error?e.message:"直送基础价处理失败"},{status});
export async function GET(){
  try{return NextResponse.json({rows:await recentDirectCosts()});}catch(e){return fail(e,500);}
}
export async function POST(req:Request){
  try{return NextResponse.json({rows:await previewDirectCosts(parseSalesInput(await req.json()))});}catch(e){return fail(e);}
}
export async function PUT(req:Request){
  const site=req.headers.get("sec-fetch-site");
  if((site&&site!=="same-origin")||!req.headers.get("content-type")?.includes("application/json"))
    return fail(new Error("请在本站预览后确认"),403);
  try{const b=await req.json();return NextResponse.json({saved:await saveDirectCosts(parseSalesInput(b.tab),b.selected)});}catch(e){return fail(e);}
}
