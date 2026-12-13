import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { oakLookupDays, reconcileOakDispatch } from "../lib/oak-legacy-freight";
import { dray, truck, type Charge, type Appointment } from "../lib/warehouse-freight-plan";
import { classifyEmptyOakStops, drayLookupNumbers, prepareFreight } from "../lib/warehouse-freight-rules";
import { buildTripFreightPlan } from "../lib/warehouse-freight-trips";
import { readFreightCharges } from "../lib/warehouse-freight-workbook";

const day="2026-08-24";
function charge(row:number,ref:string,point:string,sequence="",date=day,trailer="trailer?"):Charge {
  return {row,ref,point,code:truck,day:date,method:"卡派",legacyTruck:true,cents:point==="MCC1"?52000:40000,
    trip:{day:date,trailer,driver:trailer==="trailer?"?"":"sam",sequence}};
}
function stop(c:Charge,trailer:string,pallets:number,extra:Partial<Appointment>={}):Appointment {
  return {id:String(c.row),ref:c.ref,point:c.point!,method:c.method!,enabled:true,completed:true,rejected:false,
    trailer,driver:"sam",day:c.day,lines:[{id:c.row,container:"C"+c.row,pallets}],...extra};
}
function preview(rows:Charge[],appointments:Appointment[]){
  const total=rows.reduce((s,r)=>s+r.cents,0),notes:string[]=[];
  const dispatch=reconcileOakDispatch(rows,appointments,notes);
  const {charges,totals}=prepareFreight(dispatch,{[truck]:total},[],appointments);
  const plan=buildTripFreightPlan(charges,totals,[],appointments);
  classifyEmptyOakStops(plan,charges,appointments);
  const g=plan[truck];
  assert.equal([...Object.values(g.byOrder).flat(),...g.pending,...(g.periodOnly??[])].reduce((s,r)=>s+r.cents,0),total);
  return {...g,notes};
}

test("OAK 260: verified 8/3 and 8/4 charges share one 18-pallet dispatch, not the header quantity",()=>{
  const first=charge(10,"84504056997","MCC1","","2026-08-03","260");
  const second=charge(11,first.ref,"MCC1","","2026-08-04","260");
  const a=stop(first,"260",18,{headerPallets:19,lines:[
    {id:1,container:"A",pallets:2},{id:2,container:"B",pallets:16}]});
  const g=preview([first,second],[a]);
  assert.deepEqual(Object.values(g.byOrder).flat().map(l=>l.cents),[11556,92444]);
  assert.match(g.byOrder[1][0].basis,/2\/18 .*财务第 10、11 行/);
  assert.match(g.notes.join(" "),/\$1,040\.00/);
  assert.equal(preview([first,{...first,row:11}],[a]).pending.length,2);
  assert.equal(preview([first,second],[stop(first,"260",19)]).pending.length,2);
  assert.equal(preview([first,{...second,cents:53000}],[a]).pending.length,2);
});

test("OAK 578 pools both stops including rejection; 513 changed date and driver; 527 is separate",()=>{
  const a=charge(55,"92113048979","TCY2"), b=charge(57,"622778583","SMF3","2/2");
  const c=charge(58,"95268015975","SMF7","1/2"),d=charge(60,"92112048979","TCY2","1/2");
  const e=charge(66,"87059056997","MCC1","","2026-08-25","513");
  const rows=[a,b,c,d,e];
  const appointments=[stop(a,"578",14,{rejected:true,completed:false}),stop(b,"578",17),
    stop(c,"513",1,{driver:"other"}),stop(d,"527",26),stop(e,"513",25)];
  assert.deepEqual(oakLookupDays(rows),[day]);
  const g=preview(rows,appointments);
  assert.deepEqual(g.pending,[]);
  assert.deepEqual(rows.map(r=>g.byOrder[r.row][0].cents),[36129,43871,40000,40000,52000]);
  assert.match(g.byOrder[55][0].basis,/含拒收.*14\/31/);
  assert.match(g.byOrder[58][0].basis,/1\/1/);
  assert.match(g.byOrder[66][0].basis,/25\/25/);
  assert.equal(preview([b],appointments).pending.length,1);
  assert.equal(preview([a,b],[appointments[0],{...appointments[1],driver:"other"}]).pending.length,1);
  assert.equal(preview([{...d,trip:{...d.trip!,sequence:"1/3"}}],appointments).pending.length,1);
});

test("OAK private delivery without ISA requires unique date, zip, container and pallet evidence",()=>{
  const book=new ExcelJS.Workbook(),s=book.addWorksheet("OAK码头车队运输费-送目标仓点");
  s.addRows([["trailer号码","送货日期","目的地","重量","PO","ISA和预约时间","送仓司机","贺麟提供价格","约仓账号"],
    ["235","8月11日","STOCKTON, CA 95206","第一卸","一车两卸","送货时间：8/11\nEITU8236357-5板","sam",200,"私仓"],
    [null,"8月11日","MCC1","第二卸",null,"85197056997","sam",520,"卡派"]]);
  s.mergeCells("A2:A3");s.mergeCells("E2:E3");
  const {charges}=readFreightCharges(book,{start:"2026-08-01",end:"2026-08-25"},[{code:truck,amount:720}])!;
  assert.deepEqual(oakLookupDays(charges),["2026-08-11"]);
  const a=stop(charges[0],"235",5,{ref:"53GNG2608116357",zip:"CA 95206",point:null,
    lines:[{id:2,container:"EITU8236357",pallets:5}]});
  const b=stop(charges[1],"235",21);
  const g=preview(charges,[a,b]);
  assert.deepEqual(g.pending,[]);
  assert.equal(g.byOrder[2][0].cents,13846);
  assert.equal(g.byOrder[3][0].cents,58154);
  assert.equal(preview(charges,[a,b,{...a,id:"4",ref:"other"}]).pending.length,2);
  assert.equal(preview(charges,[{...a,zip:"CA 95207"},b]).pending.length,2);
});

test("OAK missing single charges stay in period; conflicting destination or missing pallet evidence requires review",()=>{
  const a=charge(63,"326015008992","SCK4"),b=charge(64,"86421056997","MCC1");
  const g=preview([a,b],[]);
  assert.deepEqual(g.pending,[]);
  assert.deepEqual(g.periodOnly?.map(r=>r.cents),[40000,52000]);
  assert.deepEqual(g.byOrder,{});
  assert.equal(preview([a,b],[stop(a,"1",3,{point:"SMF3"}),stop(b,"2",0,{lines:[]})]).pending.length,2);
  assert.equal(preview([{...a,legacyTruck:false}],[]).pending.length,1);
});

test("OAK combined dray: exact number wins and aliases are limited to unload registers",()=>{
  const rows:Charge[]=["EGSU9449540-1","JIUFANG-SMF6 散板"].map((container,row)=>({
    row,container,code:dray,ref:"提还柜",leg:"提还柜",orderMode:"unload",cents:55000}));
  assert.deepEqual(drayLookupNumbers(rows),["EGSU9449540-1","EGSU9449540","JIUFANG-SMF6 散板","JIUFANG-SMF6散板"]);
  const lookup=(numbers:string[])=>prepareFreight(rows,{[dray]:110000},
    numbers.map((container,i)=>({id:i+1,container,day:null,mbl:null,mode:"unload"})),[]).charges.map(c=>c.container);
  const bases=["EGSU9449540","JIUFANG-SMF6散板"];
  assert.deepEqual(lookup(bases),bases);
  assert.deepEqual(lookup([...bases,"EGSU9449540-1"]),["EGSU9449540-1",bases[1]]);
  assert.deepEqual(drayLookupNumbers([{...rows[0],leg:"提柜"}]),["EGSU9449540-1"]);
});
