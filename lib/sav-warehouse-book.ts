import ExcelJS from "exceljs";
import { dray, pickup, truck, type Charge } from "./warehouse-freight-plan";

export const savFreight:Record<string,string> = { [dray]: "108.2.1.1", [truck]: "108.2.1.2", [pickup]: "108.2.2.1" };
export type SavAccount = { code: string; label: string; cents: number };
export type SavTripStop={day:string;trailer:string;driver:string;sequence:string};
export type SavCharge = Charge & { alternate?: string;trip?:SavTripStop };
export type SavWarehouseBook = { start: string; end: string; cost: number; expense: number;
  shared: SavAccount[]; charges: SavCharge[]; totals: Record<string,number> };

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
  s.getRow(1).eachCell((c,i)=>{ if(text(c)===name) cols.push(i); });
  if(!cols[occurrence]) throw new Error(s.name+" 缺少列："+name);
  return cols[occurrence];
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
  main.eachRow(r=>{
    const code=text(r.getCell(3)); if(!/^108\.[23](?:\.\d+)*$/.test(code))return;
    if(accounts.some(a=>a.code===code))throw new Error("重复科目："+code);
    accounts.push({code,label:text(r.getCell(2)),cents:cents(r.getCell(4))});
  });
  const leaves=accounts.filter(a=>!accounts.some(b=>b.code.startsWith(a.code+".")));
  const balance=(code:string)=>{
    const total=accounts.find(a=>a.code===code)?.cents;
    if(total===undefined||total!==leaves.filter(a=>a.code.startsWith(code+".")).reduce((s,a)=>s+a.cents,0))throw new Error(code+" 与末级科目合计不符");
    return total;
  };
  const cost=balance("108.2"),expense=balance("108.3");
  const shared=leaves.filter(a=>!Object.values(savFreight).includes(a.code));
  const totals:Record<string,number>={},charges:SavCharge[]=[];
  for(const [key,code] of Object.entries(savFreight)){
    const account=leaves.find(a=>a.code===code);
    if(!account)throw new Error("缺少运费科目 "+code);
    totals[key]=account.cents;
    if(key===dray){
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
      const self=key===pickup,s=sheet(self?"亚马逊自提":"SAV车队运输服务费-送目标仓点");
      const id=col(s,self?"Shipment ID":"预约号码"), dest=col(s,self?"Shipment delivery location":"目的地"), amount=col(s,self?"Amount paid":"价格");
      const method=self?0:col(s,"派送方式"), alt=self?col(s,"Shipment Ref ID"):0, invoice=self?col(s,"Invoice ID"):0, currency=self?col(s,"Amount paid unit"):0, paid=self?col(s,"Date paid"):0;
      const tripCols=self?null:{day:col(s,"送货日期"),trailer:col(s,"Trailer/柜号"),driver:col(s,"送仓司机"),sequence:col(s,"卸货顺序")};
      s.eachRow((r,row)=>{
        if(row===1)return;
        const ref=text(r.getCell(id)),point=text(r.getCell(dest)).toUpperCase();
        if(!ref&&!point)return;
        if(self&&text(r.getCell(currency)).toUpperCase()!=="USD")throw new Error("自提清单币种不是 USD");
        charges.push({code:key,ref,point,row,cents:cents(r.getCell(amount)),method:self?"自提":text(r.getCell(method)),
          issue:!ref||!point?"缺少预约号或目的地":undefined,alternate:self?text(r.getCell(alt)):undefined,
          invoiceId:self?text(r.getCell(invoice)):undefined,paidAt:self?text(r.getCell(paid)):undefined,
          trip:tripCols?tripStop(r,tripCols):undefined});
      });
    }
    if(charges.filter(c=>c.code===key).reduce((s,c)=>s+c.cents,0)!==totals[key])throw new Error(code+" 运输清单与科目金额不符");
  }
  return {start,end,cost,expense,shared,totals,charges};
}
