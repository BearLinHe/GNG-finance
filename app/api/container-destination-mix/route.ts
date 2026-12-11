import {NextRequest,NextResponse} from "next/server";
import {readDestinationMix} from "@/lib/container-destination-db";
import {withSavReadonly} from "@/lib/sav-source-db";
import {readOakDestinationMix} from "@/lib/source-db";

export const dynamic="force-dynamic";
export async function GET(req:NextRequest){
  const p=req.nextUrl.searchParams,site=p.get("site"),raw=p.get("id")??"",id=Number(raw);
  if((site!=="sav"&&site!=="oak")||!/^\d+$/.test(raw)||!Number.isSafeInteger(id)||id<1)
    return NextResponse.json({error:"仓库或订单编号无效"},{status:400});
  try{
    const mix=site==="sav"?await withSavReadonly(c=>readDestinationMix(c,id,site)):await readOakDestinationMix(id);
    return mix?NextResponse.json(mix,{headers:{"Cache-Control":"no-store"}}):NextResponse.json({error:"未找到此柜的有效订单"},{status:404});
  }catch{return NextResponse.json({error:"无法读取目的仓点，请稍后重试"},{status:503});}
}
