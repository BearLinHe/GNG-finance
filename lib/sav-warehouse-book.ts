import ExcelJS from "exceljs";
import { createHash } from "node:crypto";
import { restoreWorkbookCachedZeros } from "./oak-workbook-cache";
import { dray, pickup, truck, type Charge } from "./warehouse-freight-plan";

export const savFreight:Record<string,string> = { [dray]: "108.2.1.1", [truck]: "108.2.1.2", [pickup]: "108.2.2.1" };
export type SavAccount = { code: string; label: string; cents: number; sourceCode?:string };
export type SavTripStop={day:string;trailer:string;driver:string;sequence:string;block?:number};
export type SavCharge = Charge & { alternate?: string;trip?:SavTripStop;legacyTruck?:boolean };
export type SavWarehouseBook = { start: string; end: string; cost: number; expense: number;
  shared: SavAccount[]; charges: SavCharge[]; totals: Record<string,number>; notes?:string[] };

function value(c: ExcelJS.Cell) {
  if(c.type===ExcelJS.ValueType.Formula)return c.result;
  const v = c.value;
  return v && typeof v === "object" && "result" in v ? v.result : v;
}
const text = (c: ExcelJS.Cell) => String(value(c) ?? "").trim();
function tripStop(r:ExcelJS.Row,cols:{day:number;trailer:number;driver:number;sequence:number}):SavTripStop {
  const day=value(r.getCell(cols.day)),seq=value(r.getCell(cols.sequence));
  // Excel frequently stores "6/8" as June 8. The month is the stop index, not the service month.
  const sequence=seq instanceof Date?(seq.getUTCMonth()+1)+"/"+seq.getUTCDate():String(seq??"").normalize("NFKC").replace(/\s+/g,"");
  const dayText=day instanceof Date?day.toISOString().slice(0,10):String(day??"").trim().match(/^(\d{4}-\d{2}-\d{2})(?:$|[T ])/)?.[1]??"";
  return {day:dayText,trailer:text(r.getCell(cols.trailer)),driver:text(r.getCell(cols.driver)),sequence};
}
function cents(c: ExcelJS.Cell) {
  const v = value(c);
  if (typeof v !== "number" || !Number.isSafeInteger(Math.round(v*100)) || Math.abs(v*100-Math.round(v*100))>0.0001)
    throw new Error(c.worksheet.name+" "+c.address+" 金额无效");
  return Math.round(v*100);
}
function col(s: ExcelJS.Worksheet, name: string, occurrence=0) {
  const cols:number[]=[];
  s.getRow(1).eachCell((c,i)=>{
    const raw=value(c),label=raw&&typeof raw==="object"&&"hyperlink" in raw?raw.text:raw;
    const plain=label&&typeof label==="object"&&"richText" in label?(label as ExcelJS.CellRichTextValue).richText.map(run=>run.text).join(""):String(label??"");
    if(plain.trim()===name) cols.push(i);
  });
  if(!cols[occurrence]) throw new Error(s.name+" 缺少列："+name);
  return cols[occurrence];
}
const legacyDraySheet="SAV码头车队运输费-提还柜",legacyTruckSheet="SAV码头车队运输费-送目标仓点";
// The old chart predates payroll tax, Uber Freight and fuel, and includes a separate platform fee.
const oldAccounts: Record<string,[string,string]>={
  "107.2.3.1":["车行-Montherahip","108.2.3.2"],"107.2.3.2":["车行-其他","108.2.3.3"],
  "107.2.4":["人工","108.2.4"],"107.2.5":["卡板（durms pallets）","108.2.6"],"107.2.6":["缠绕膜","108.2.7"],
  "107.3.7":["拿货平台账号费","107.3.7"],"107.3.8":["快递费","108.3.7"],
  "107.3.9":["维修费","108.3.8"],"107.3.9.1":["维修费-维修部帮SAV仓库维修","108.3.8.1"],
  "107.3.10":["派送费","108.3.9"],"107.3.10.1":["派送费-长途帮SAV仓库送东西","108.3.9.1"],
  "107.3.11":["电费","108.3.10"],
};
// Reviewed non-chargeable invoice rows; never infer an exclusion just from a "-2" suffix.
const reviewedDrayExclusions=new Set([
  "9038c3513eed77cfc2cb61224b0ab239ab2ece32f8d7872c3d3f5da48e2ea7df",
  "d96fd583a8acf99ed45711b6429bf582edabbcc2e71f4d759e99cde3c330838c",
]);
function legacyDray(s:ExcelJS.Worksheet,total:number,start:string,end:string,notes:string[]):SavCharge[]{
  const countCol=col(s,"拆柜-提还柜数量"),id=col(s,"Container#"),dept=col(s,"部门"),inv=col(s,"Invoice #");
  if(text(s.getCell(2,countCol))!=="拆柜-提还柜单价")throw new Error("未找到拆柜提还柜单价");
  const count=value(s.getCell(1,countCol+1)),rate=cents(s.getCell(2,countCol+1));
  if(typeof count!=="number"||!Number.isSafeInteger(count)||count<0||rate<0||count*rate!==total)
    throw new Error("提还柜数量 × 单价与科目金额不符");
  const charges:SavCharge[]=[];
  const excluded=new Set<string>();
  s.eachRow((r,row)=>{
    if(row===1)return;
    const container=text(r.getCell(id)).toUpperCase();
    if(!container&&!text(r.getCell(dept)))return;
    if(text(r.getCell(dept))!=="SAV"||!container)throw new Error("提还柜明细第 "+row+" 行部门或柜号无效");
    const invoiceId=text(r.getCell(inv)),key=createHash("sha256").update(JSON.stringify([start,end,container,invoiceId])).digest("hex");
    if(reviewedDrayExclusions.has(key)){
      if(excluded.has(key))throw new Error("已核对的不计费行重复："+container);
      excluded.add(key);notes.push(`提还柜第 ${row} 行 ${container}（${invoiceId}）已确认不另收费`);return;
    }
    charges.push({code:dray,leg:"提还柜",row,container,invoiceId,ref:"提还柜",cents:rate});
  });
  if(charges.length===count)return charges;
  return [{code:dray,row:1,ref:"拆柜-提还柜数量",cents:total,issue:`汇总计费 ${count} 笔，清单待计费 ${charges.length} 行；待确认计费范围，未分柜`}];
}
function legacyTrip(r:ExcelJS.Row,cols:{day:number;trailer:number;driver:number;sequence:number},start:string,end:string):SavTripStop{
  const trailer=r.getCell(cols.trailer),note=text(r.getCell(cols.sequence)),m=note.match(/([一二两三四五六七八九\d]+)卸第([一二两三四五六七八九\d]+)卸/);
  const num=(x:string)=>x==="两"?2:Number(x)||"〇一二三四五六七八九".indexOf(x);
  const date=text(r.getCell(cols.day)).match(/^(\d{1,2})月(\d{1,2})日$/);
  const day=date?[start,end].map(d=>d.slice(0,4)+"-"+date[1].padStart(2,"0")+"-"+date[2].padStart(2,"0")).find(d=>d>=start&&d<=end):undefined;
  // A vertically merged trailer is one trip, including rows without an explicit stop note.
  return {day:day??"",trailer:text(trailer.master),driver:text(r.getCell(cols.driver)),
    sequence:m?num(m[2])+"/"+num(m[1]):note.includes("卸")||trailer.isMerged?"卸序待核":"",
    block:trailer.isMerged?Number(trailer.master.row):undefined};
}
export function readSavWarehouseBook(book: ExcelJS.Workbook): SavWarehouseBook {
  const sheet=(name:string)=>{ const s=book.getWorksheet(name); if(!s) throw new Error("缺少 "+name); return s; };
  const main=book.worksheets[0], title=text(main.getCell("A1"));
  const year=Number(title.match(/(20\d\d).*SAV仓库损益表/i)?.[1]);
  const period=main.getRow(1).values.toString().match(/核算期间[：:]\s*(\d{1,2})\.(\d{1,2})\s*[-至]\s*(\d{1,2})\.(\d{1,2})/);
  if(!year||!period)throw new Error("未找到 SAV 损益表账期");
  function date(y:number,m:string,d:string) {
    const v=[y,m.padStart(2,"0"),d.padStart(2,"0")].join("-");
    if(!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)throw new Error("损益表日期无效");
    return v;
  }
  const start=date(year-(+period[1]>+period[3]?1:0),period[1],period[2]),end=date(year,period[3],period[4]);
  if(start>end)throw new Error("账期日期错误");
  const accounts:SavAccount[]=[];
  const legacy=Boolean(book.getWorksheet(legacyDraySheet)&&book.getWorksheet(legacyTruckSheet));
  main.eachRow(r=>{
    const original=text(r.getCell(3)),label=text(r.getCell(2));
    if(!/^10[78]\.[23](?:\.\d+)*$/.test(original))return;
    if(original.startsWith("107.")!==legacy)throw new Error("SAV 科目编码和运输明细页版本不一致："+original);
    const entry=legacy?oldAccounts[original]:undefined;
    if(entry&&entry[0]!==label)throw new Error("旧版 SAV 科目名称不符："+original+" "+label);
    const code=entry?.[1]??original.replace(/^107\./,"108.");
    if(accounts.some(a=>a.code===code))throw new Error("重复科目："+code);
    accounts.push({code,label,cents:cents(r.getCell(4)),...(legacy?{sourceCode:original}:{})});
  });
  const source=(a:SavAccount)=>a.sourceCode??a.code;
  const leaves=accounts.filter(a=>!accounts.some(b=>source(b).startsWith(source(a)+".")));
  const balance=(code:string)=>{
    const parent=accounts.find(a=>a.code===code);
    if(!parent)throw new Error("缺少 SAV 汇总科目 "+code);
    const sum=leaves.filter(a=>source(a).startsWith(source(parent)+".")).reduce((s,a)=>s+a.cents,0);
    if(parent.cents!==sum)throw new Error(`${source(parent)} 合计 $${(parent.cents/100).toFixed(2)}，末级科目合计 $${(sum/100).toFixed(2)}`);
    return parent.cents;
  };
  const cost=balance("108.2"),expense=balance("108.3");
  const shared=leaves.filter(a=>!Object.values(savFreight).includes(a.code));
  const totals:Record<string,number>={},charges:SavCharge[]=[],notes:string[]=[];
  for(const [key,code] of Object.entries(savFreight)){
    const account=leaves.find(a=>a.code===code);
    if(!account)throw new Error("缺少运费科目 "+code);
    totals[key]=account.cents;
    if(key===dray&&legacy)charges.push(...legacyDray(sheet(legacyDraySheet),account.cents,start,end,notes));
    else if(key===dray){
      const s=sheet("SAV车队运输服务费-提还柜");
      for(const [i,leg] of ["提柜","还柜"].entries()){
        const id=col(s,"柜号",i), mbl=col(s,"MBL",i), od=col(s,"订单日期",i), count=col(s,leg+"数量");
        if(text(s.getCell(2,count))!==leg+"单价")throw new Error("未找到"+leg+"单价");
        const rate=cents(s.getCell(2,count+1));let seen=0;
        s.eachRow((r,row)=>{
          const container=text(r.getCell(id)).toUpperCase();if(row===1||!container)return;
          const orderDate=value(r.getCell(od));
          charges.push({code:key,leg,container,ref:leg,row,cents:rate,mbl:text(r.getCell(mbl)),orderDay:orderDate instanceof Date?orderDate.toISOString().slice(0,10):undefined});seen++;
        });
        if(seen!==Number(value(s.getCell(1,count+1))))throw new Error(leg+"清单数量不一致");
      }
    }else{
      const self=key===pickup,s=sheet(self?"亚马逊自提":legacy?legacyTruckSheet:"SAV车队运输服务费-送目标仓点");
      const id=col(s,self?"Shipment ID":legacy?"ISA":"预约号码"), dest=col(s,self?"Shipment delivery location":"目的地"), amount=col(s,self?"Amount paid":"价格");
      const method=self?0:col(s,"派送方式"), alt=self?col(s,"Shipment Ref ID"):0, invoice=self?col(s,"Invoice ID"):0, currency=self?col(s,"Amount paid unit"):0, paid=self?col(s,"Date paid"):0;
      const tripCols=self?null:{day:col(s,legacy?"预约日期":"送货日期"),trailer:col(s,legacy?"Trailer":"Trailer/柜号"),driver:col(s,"送仓司机"),sequence:col(s,legacy?"备注":"卸货顺序")};
      s.eachRow((r,row)=>{
        if(row===1)return;
        const ref=text(r.getCell(id)),point=text(r.getCell(dest)).toUpperCase();
        if(!ref&&!point)return;
        if(self&&text(r.getCell(currency)).toUpperCase()!=="USD")throw new Error("自提清单币种不是 USD");
        charges.push({code:key,ref,point,row,cents:cents(r.getCell(amount)),method:self?"自提":text(r.getCell(method)),
          issue:!ref||!point?"缺少预约号或目的地":undefined,alternate:self?text(r.getCell(alt)):undefined,
          invoiceId:self?text(r.getCell(invoice)):undefined,paidAt:self?text(r.getCell(paid)):undefined,
          trip:tripCols?(legacy?legacyTrip(r,tripCols,start,end):tripStop(r,tripCols)):undefined,
          ...(legacy&&!self?{legacyTruck:true}:{})});
      });
    }
    if(charges.filter(c=>c.code===key).reduce((s,c)=>s+c.cents,0)!==totals[key])throw new Error(code+" 运输清单与科目金额不符");
  }
  return {start,end,cost,expense,shared,totals,charges,...(notes.length?{notes}:{})};
}
export async function parseSavWarehouseWorkbook(buffer:Buffer){
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  await restoreWorkbookCachedZeros(book,buffer);
  return readSavWarehouseBook(book);
}
