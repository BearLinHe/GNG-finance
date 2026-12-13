import ExcelJS from "exceljs";
import { createHash } from "node:crypto";
import { restoreWorkbookCachedZeros } from "./oak-workbook-cache";
import { dray, pickup, truck, type Charge, type FreightTrip } from "./warehouse-freight-plan";
import {cellValue as value,cellText as text,freightColumns,expenseSheet,excelKey,freightDate,freightSequence,moneyValue,readReportPeriod,reportHeader} from "./warehouse-excel";

export const savFreight:Record<string,string> = { [dray]: "108.2.1.1", [truck]: "108.2.1.2", [pickup]: "108.2.2.1" };
export type SavAccount = { code: string; label: string; cents: number; sourceCode?:string };
export type SavTripStop=FreightTrip;
export type SavCharge=Charge;
export type SavWarehouseBook = { start: string; end: string; cost: number; expense: number;
  shared: SavAccount[]; charges: SavCharge[]; totals: Record<string,number>; notes?:string[] };

function tripStop(r:ExcelJS.Row,cols:{day:number;trailer:number;driver:number;sequence:number}):SavTripStop {
  return {day:freightDate(r.getCell(cols.day)),trailer:text(r.getCell(cols.trailer)),driver:text(r.getCell(cols.driver)),
    sequence:cols.sequence?freightSequence(r.getCell(cols.sequence)):""};
}
function cents(c: ExcelJS.Cell) {
  const v=moneyValue(c);
  if(!Number.isSafeInteger(Math.round(v*100))||Math.abs(v*100-Math.round(v*100))>0.0001)
    throw new Error(c.worksheet.name+" "+c.address+" 金额无效；公式请在 Excel 中重新计算并保存");
  return Math.round(v*100);
}
function col(s: ExcelJS.Worksheet, name: string, occurrence=0,aliases:string[]=[]) {
  const cols=freightColumns(s,name,...aliases);
  if(!cols[occurrence])throw new Error(s.name+" 缺少列："+name);
  if(cols.length>1&&!["柜号","MBL","订单日期"].includes(name))throw new Error(s.name+" 列重复："+name);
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
  return {day:day??freightDate(r.getCell(cols.day)),trailer:text(trailer.master),driver:text(r.getCell(cols.driver)),
    sequence:m?num(m[2])+"/"+num(m[1]):note.includes("卸")||trailer.isMerged?"卸序待核":"",
    block:trailer.isMerged?Number(trailer.master.row):undefined};
}
export function readSavWarehouseBook(book: ExcelJS.Workbook): SavWarehouseBook {
  const sheet=(name:string,...aliases:string[])=>{const s=expenseSheet(book,[name,...aliases]);if(!s)throw new Error("缺少 "+name);return s};
  const reports=book.worksheets.filter(s=>/SAV仓库损益表/.test(excelKey(text(s.getCell("A1")))));
  if(reports.length!==1)throw new Error("请上传一张 SAV 仓库损益汇总表");
  const main=reports[0],title=excelKey(text(main.getCell("A1")));
  const year=Number(title.match(/(20\d\d).*SAV仓库损益表/)?.[1]);
  const header=reportHeader(main);
  const period=readReportPeriod(main,Math.max(header?.header??0,Math.min(main.rowCount,5)),year);
  if(!period)throw new Error("未找到 SAV 损益表账期");
  const {start,end}=period;
  const accounts:SavAccount[]=[];
  const legacy=Boolean(expenseSheet(book,[legacyDraySheet])&&expenseSheet(book,[legacyTruckSheet]));
  main.eachRow(r=>{
    const original=excelKey(text(r.getCell(header?.codeCol??3))),label=text(r.getCell(header?.labelCol??2));
    if(!/^10[78]\.[23](?:\.\d+)*$/.test(original))return;
    if(original.startsWith("107.")!==legacy)throw new Error("SAV 科目编码和运输明细页版本不一致："+original);
    const entry=legacy?oldAccounts[original]:undefined;
    if(entry&&excelKey(entry[0])!==excelKey(label))throw new Error("旧版 SAV 科目名称不符："+original+" "+label);
    const code=entry?.[1]??original.replace(/^107\./,"108.");
    if(accounts.some(a=>a.code===code))throw new Error("重复科目："+code);
    accounts.push({code,label,cents:cents(r.getCell(header?.amountCol??4)),...(legacy?{sourceCode:original}:{})});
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
      const s=sheet("SAV车队运输服务费-提还柜","SAV车队运输费-提还柜");
      const blocks=freightColumns(s,"柜号");
      if(blocks.length!==2)throw new Error(s.name+" 应有提柜、还柜两个柜号区块");
      for(const [i,leg] of ["提柜","还柜"].entries()){
        // September only has MBL on the return side. Never borrow a column from the other leg.
        const id=blocks[i],end=blocks[i+1]??Infinity,count=col(s,leg+"数量");
        const within=(name:string)=>freightColumns(s,name).filter(k=>k>=id&&k<end);
        const mbl=within("MBL"),od=within("订单日期"),mode=within("操作方式");
        if(mbl.length>1||od.length!==1)throw new Error(s.name+" "+leg+"区"+(mbl.length>1?" MBL 列重复":"订单日期列缺失或重复"));
        if(text(s.getCell(2,count))!==leg+"单价")throw new Error("未找到"+leg+"单价");
        const rate=cents(s.getCell(2,count+1));let seen=0;
        s.eachRow((r,row)=>{
          const container=text(r.getCell(id)).toUpperCase();if(row===1||!container)return;
          const operation=mode.length===1?text(r.getCell(mode[0])):"";
          charges.push({code:key,leg,container,ref:leg,row,cents:rate,mbl:mbl.length?text(r.getCell(mbl[0])):undefined,
            orderMode:operation==="拆柜"?"unload":operation==="直送"?"direct_delivery":undefined,
            orderDay:freightDate(r.getCell(od[0]))||undefined});seen++;
        });
        if(seen!==Number(value(s.getCell(1,count+1))))throw new Error(leg+"清单数量不一致");
      }
    }else{
      const self=key===pickup,s=self?sheet("亚马逊自提","Amazon自提"):legacy?sheet(legacyTruckSheet):
        sheet("SAV车队运输服务费-送目标仓点","SAV车队运输服务费-送目标仓","SAV车队运输费-送目标仓点","SAV车队运输费-送目标仓");
      const id=self?col(s,"Shipment ID"):col(s,"预约号码",0,["ISA","ISA/预约号","预约号"]), dest=col(s,self?"Shipment delivery location":"目的地"), amount=col(s,self?"Amount paid":"价格");
      const method=self?0:col(s,"派送方式"), alt=self?freightColumns(s,"Shipment Ref ID")[0]:0, invoice=self?col(s,"Invoice ID"):0, currency=self?col(s,"Amount paid unit"):0, paid=self?col(s,"Date paid"):0;
      const palletCol=self?0:freightColumns(s,"板数")[0];
      const tripCols=self?null:{day:col(s,"送货日期",0,["预约日期","送仓时间"]),trailer:col(s,"Trailer/柜号",0,["Trailer"]),driver:col(s,"送仓司机"),sequence:legacy?col(s,"备注"):freightColumns(s,"卸货顺序","趟次/卸序")[0]};
      s.eachRow((r,row)=>{
        if(row===1)return;
        const alternate=alt?text(r.getCell(alt)):undefined;
        const ref=text(r.getCell(id))||alternate||"",point=text(r.getCell(dest)).toUpperCase();
        if(!ref&&!point)return;
        if(self&&text(r.getCell(currency)).toUpperCase()!=="USD")throw new Error("自提清单币种不是 USD");
        const pallets=palletCol?text(r.getCell(palletCol)):"";
        charges.push({code:key,ref,point,row,cents:cents(r.getCell(amount)),method:self?"自提":text(r.getCell(method)),
          reportedPallets:/^\d+$/.test(pallets)?Number(pallets):undefined,
          issue:!ref||!point?"缺少预约号或目的地":undefined,alternate,
          invoiceId:self?text(r.getCell(invoice)):undefined,paidAt:self?text(r.getCell(paid)):undefined,
          trip:tripCols?(legacy?legacyTrip(r,tripCols,start,end):tripStop(r,tripCols)):undefined,
          ...(legacy&&!self?{legacyTruck:true,emptyStop:(r.values as ExcelJS.CellValue[]).some((_,i)=>i>0&&text(r.getCell(i)).includes("空约"))}:{})});
      });
    }
    const detail=charges.filter(c=>c.code===key).reduce((s,c)=>s+c.cents,0);
    if(detail!==totals[key])throw new Error(code+" 运输清单与科目金额不符：明细 $"+(detail/100).toFixed(2)+"，科目 $"+(totals[key]/100).toFixed(2));
  }
  return {start,end,cost,expense,shared,totals,charges,...(notes.length?{notes}:{})};
}
export async function parseSavWarehouseWorkbook(buffer:Buffer){
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as ExcelJS.Buffer,{ignoreNodes:["drawing","picture","extLst"]});
  await restoreWorkbookCachedZeros(book,buffer);
  return readSavWarehouseBook(book);
}
