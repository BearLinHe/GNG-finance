import ExcelJS from "exceljs";
import { NextRequest, NextResponse } from "next/server";
import { readSavWarehouseBook, savFreight } from "@/lib/sav-warehouse-book";
import { confirmSavLedger, matchSavBook, readSavBills, readSavOrderInfo, readSavLedgers, stageSavLedgers } from "@/lib/sav-warehouse-db";
import { savExpenseLines } from "@/lib/sav-warehouse-ledger";
import { SavRuntimeError } from "@/lib/sav-runtime-error";

export const dynamic="force-dynamic";
export const maxDuration=60;
const names:Record<string,string>={"107.2.1.1":"提还柜","107.2.1.2":"送目标仓点","107.2.2.1":"Amazon 自提"};
const error=(message:string,status=400)=>NextResponse.json({error:message},{status});
export async function GET(req:NextRequest){
  try{
    const records=await readSavLedgers(),periods=records.map(({ledger:l,confirmed})=>({start:l.start,end:l.end,confirmed}));
    if(!records.length)return NextResponse.json({periods});
    const p=req.nextUrl.searchParams,start=p.get("period")||periods[periods.length-1].start;
    const rec=records.find(r=>r.ledger.start===start);
    if(!rec)return error("周期不存在",404);
    const l=rec.ledger,ledgers=records.filter(r=>!rec.confirmed||r.confirmed).map(r=>r.ledger);
    const member=new Map(l.members.map(m=>[m.id,m])),containers=new Map(l.members.map(m=>[m.id,m.container]));
    for(const g of Object.values(l.freight))for(const [id,lines] of Object.entries(g.byOrder))containers.set(Number(id),lines[0].container);
    if(p.has("id")){
      const id=Number(p.get("id"));if(!Number.isSafeInteger(id)||!((await readSavOrderInfo([...containers.keys()],l.start,l.end)).some(o=>o.id===id)))return error("本期没有此柜",404);
      return NextResponse.json({bills:await readSavBills([id]),lines:savExpenseLines(ledgers,id)});
    }
    const groups=Object.entries(l.freight);
    const pending=groups.flatMap(([k,g])=>g.pending.map(v=>({...v,label:names[k]})));
    const accounts=[...groups.map(([k,g])=>({code:savFreight[k],label:names[k],cents:g.totalCents})),...l.shared];
    const header={periods,start,confirmed:rec.confirmed,digest:rec.digest,source:l.source,cost:l.cost,expense:l.expense,accounts,pending,
      shared:l.shared.reduce((s,x)=>s+x.cents,0),count:l.members.length};
    if(p.get("view")==="expenses")return NextResponse.json(header);
    const info=await readSavOrderInfo([...containers.keys()],l.start,l.end),bills=await readSavBills(info.map(o=>o.id));
    const rows=info.map(({id,container,customer,pickup})=>{
      const m=member.get(id),inv=bills.filter(b=>b.id===id);
      const income=inv.length&&inv.every(b=>b.currency==="USD"&&b.cents!==null)?inv.reduce((s,b)=>s+b.cents!,0):null;
      const lines=savExpenseLines(ledgers,id),expense=lines.reduce((s,x)=>s+x.cents,0);
      const hasCommon=ledgers.some(other=>other.members.some(v=>v.id===id));
      return {id,container,customer,pickup,hasFreight:groups.some(([,g])=>Boolean(g.byOrder[id])),unload:m?.unload||null,income,expense,balance:income!==null&&hasCommon?income-expense:null,bills:inv.length,
        lineCount:lines.length,billStatuses:[...new Set(inv.map(b=>b.status))]};
    });
    return NextResponse.json({...header,rows});
  }catch(e){return error(e instanceof SavRuntimeError?e.message:"SAV 仓库核算读取失败",503);}
}
export async function POST(req:NextRequest){
  if(req.headers.get("origin")&&req.headers.get("origin")!==req.nextUrl.origin)return error("请求来源无效",403);
  if(req.headers.get("content-type")?.includes("application/json")){
    try{
      const {start,digest}=await req.json();
      if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^[0-9a-f]{64}$/.test(digest))return error("预览版本无效");
      return await confirmSavLedger(start,digest)?NextResponse.json({confirmed:true}):error("预览已变化，请刷新后核对",409);
    }catch{return error("确认未完成，请刷新检查",503);}
  }
  let counts;
  try{
    const file=(await req.formData()).get("file");
    if(!file||typeof file==="string"||!file.name.endsWith(".xlsx")||file.size>4*1024*1024)return error("请选择 4 MB 以内的 SAV 损益表 .xlsx");
    const book=new ExcelJS.Workbook();await book.xlsx.load(await file.arrayBuffer());
    counts={parsed:readSavWarehouseBook(book),source:file.name};
  }catch(e){return error(e instanceof Error?e.message:"无法读取 Excel");}
  try{
    const ledger=await matchSavBook(counts.parsed,counts.source);await stageSavLedgers([ledger]);
    return NextResponse.json({start:ledger.start});
  }catch(e){return error(e instanceof SavRuntimeError||e instanceof Error&&/周期|分摊|分配|不符|重复/.test(e.message)?e.message:"无法生成 SAV 仓库预览",409);}
}
