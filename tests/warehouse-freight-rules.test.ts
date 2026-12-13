import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import {dray,truck,pickup,type Charge,type Appointment} from "../lib/warehouse-freight-plan";
import {classifyEmptyOakStops,prepareFreight} from "../lib/warehouse-freight-rules";
import {freightReport,freightCsv} from "../lib/warehouse-freight-report";
import {buildTripFreightPlan} from "../lib/warehouse-freight-trips";
import {cancelledBeforeLoad} from "../lib/warehouse-freight-source";
import {readFreightCharges} from "../lib/warehouse-freight-workbook";
import {readReportPeriod} from "../lib/warehouse-excel";
import {planSavLedger} from "../lib/sav-warehouse-ledger";
import {estimateSavDirect} from "../lib/sav-direct-price";

const day="2027-01-03";
const charge=(ref:string,cents:number,row=2):Charge=>({ref,cents,row,code:truck,point:"P"+ref,method:"卡派"});
const appt=(c:Charge,id:number,pallets:number):Appointment=>({
  id:String(id),ref:c.ref,method:c.method!,point:c.point!,enabled:true,completed:true,rejected:false,
  lines:[{id,container:"C"+id,pallets}]
});
const self:Charge={code:pickup,ref:"S",point:"P",row:4,method:"自提",cents:17440,invoiceId:"I",paidAt:day};
function totals(cs:Charge[]){
  return Object.fromEntries([truck,dray,pickup].map(code=>[code,cs.filter(c=>c.code===code).reduce((s,c)=>s+c.cents,0)]));
}
function allocate(cs:Charge[],as:Appointment[]){
  const p=prepareFreight(cs,totals(cs),[],as);
  return buildTripFreightPlan(p.charges,p.totals,[],as);
}
function sav(cs:Charge[],as:Appointment[],points=new Map<number,string[]>()){
  return planSavLedger({start:day,end:day,shared:[],totals:totals(cs),charges:cs,cost:cs.reduce((s,c)=>s+c.cents,0),expense:0},
    "test.xlsx",[{id:5,container:"C5",unload:day}],[],as,points);
}

test("one source trip pools finance charges and splits on detail lines even if reported pallets differ",()=>{
  const a={...charge("a",44000),reportedPallets:6},b={...charge("b",20000,3),reportedPallets:20};
  const first={...appt(a,1,1),tripId:"oak",stop:1},second={...appt(b,2,29),tripId:"oak",stop:2};
  const g=allocate([a,b],[second,first])[truck];
  assert.deepEqual(g.pending,[]);
  assert.deepEqual(Object.values(g.byOrder).flat().map(l=>l.cents),[2133,61867]);
  assert.match(g.byOrder[1][0].basis,/1\/30/);
  assert.equal(allocate([a,b],[first,{...second,stop:1}])[truck].pending.length,2);
  assert.equal(allocate([a,b],[first,{...second,lines:[]}])[truck].pending.length,2);
});

test("an explicit zero stop on a verified source trip adds money but no weight; blanks and all-zero runs stay pending",()=>{
  const first=charge("a",20000),last={...charge("b",115000,3),reportedPallets:0,trip:{trailer:"553",day,driver:"D",sequence:"2/2"}};
  const a={...appt(first,1,4),tripId:"t",stop:1},b={...appt(last,2,0),tripId:"t",stop:2,trailer:"553",day,completed:false,headerPallets:0};
  for(const lines of [[],b.lines]){
    const g=allocate([first,last],[a,{...b,lines}])[truck];
    assert.equal(g.byOrder[1][0].cents,135000);
    assert.equal(g.byOrder[2],undefined);
  }
  for(const changed of [{trailer:"554"},{headerPallets:2},{lines:[{id:null,container:null,pallets:0}]}]){
    assert.equal(allocate([first,last],[a,{...b,...changed}])[truck].pending.length,2);
  }
  assert.equal(allocate([first,{...last,reportedPallets:undefined}],[a,b])[truck].pending.length,2);
  const zero=allocate([{...first,reportedPallets:0},last],[{...a,lines:[],headerPallets:0},b])[truck];
  assert.equal(zero.pending.length,2);
  assert.deepEqual(zero.byOrder,{});
});

test("a verified unbilled sibling adds pallets but no price, and never uses another trip",()=>{
  const a=charge("a",66000);
  const first={...appt(a,1,6),tripId:"t",stop:1};
  const other={...appt(charge("b",0),2,19),tripId:"t",stop:2,completed:false,rejected:true};
  const g=allocate([a],[first,other,{...appt(charge("c",0),3,10),tripId:"other"}])[truck];
  assert.equal(g.byOrder[1][0].cents,15840);
  assert.equal(g.byOrder[2][0].cents,50160);
  assert.equal(g.byOrder[3],undefined);
  assert.equal(allocate([a],[first,{...other,rejected:false}])[truck].pending.length,1);
});

test("legacy merged runs can cross dates and drivers only with corroborating trailer and dates",()=>{
  const cs=[1,2].map(i=>({...charge(String(i),i===1?50000:20000,i+1),legacyTruck:true,
    trip:{day:i===1?day:"2027-01-04",trailer:"926",driver:String(i),sequence:i+"/2",block:2}}));
  const as=cs.map((c,i)=>({...appt(c,i+1,1),day:c.trip.day,trailer:"926-"+(i+1)}));
  assert.equal(allocate(cs,as)[truck].byOrder[1][0].cents,35000);
  for(const bad of [{day},{trailer:"926-1"},{trailer:"999"}]){
    assert.equal(allocate(cs,[as[0],{...as[1],...bad}])[truck].pending.length,2);
  }
});

test("only unique rounded references on the same day, trailer and destination can be recovered",()=>{
  const c={...charge("180862000000",140000),legacyTruck:true,trip:{day,trailer:"179",driver:"A",sequence:""}};
  const a={...appt(c,1,1),ref:"180862004978",trailer:"179",day};
  assert.equal(allocate([c],[a])[truck].byOrder[1][0].ref,a.ref);
  for(const list of [[a,{...a,ref:"180862004979"}],[{...a,trailer:"180"}],[{...a,point:"B"}]]){
    assert.equal(allocate([c],list)[truck].pending.length,1);
  }
});

test("no-load rules remove truck and pickup costs only after reconciling the original totals",()=>{
  assert.equal(cancelledBeforeLoad(["取消，未装"],false,false),true);
  for(const text of ["疑似取消不装","上一站赶不上取消未装","拒收","未取消不装"])
    assert.equal(cancelledBeforeLoad([text],false,false),false);
  assert.equal(cancelledBeforeLoad(["取消不装"],true,false),false);
  assert.equal(cancelledBeforeLoad(["取消不装"],false,true),false);
  const cs=[self,charge("x",50000)];
  const as=cs.map((c,i)=>({...appt(c,i+1,1),completed:false,noLoad:true}));
  assert.equal(sav(cs,as).cost,0);
  assert.equal(sav([self],[as[0],{...as[0],noLoad:false}]).freight[pickup].pending.length,1);
  assert.throws(()=>prepareFreight(cs,totals([self]),[],as),/金额不符/);
});

test("paid pickup invoices combine once, including a unique shipped LTL alternate, but duplicates are held",()=>{
  const c={...self,alternate:"alt"},d={...c,row:5,invoiceId:"II",cents:41997};
  const a={...appt(c,1,10),ref:"alt",method:"LTL",shipped:true};
  const g=allocate([c,d],[a])[pickup];
  assert.equal(g.byOrder[1].length,1);
  assert.equal(g.byOrder[1][0].cents,59437);
  assert.equal(g.byOrder[1][0].payments?.length,2);
  assert.equal(allocate([c,{...d,invoiceId:"i"}],[a])[pickup].pending.length,2);
  assert.equal(allocate([c],[{...a,shipped:false}])[pickup].pending.length,1);
  assert.equal(allocate([c],[a,appt(c,2,10)])[pickup].pending.length,1);
});

test("a confirmed OAK zero-pallet single stays in the period but not the pending export",()=>{
  const c={...charge("165016027988",44000),point:"SCK8",reportedPallets:0};
  const a={...appt(c,1,0),headerPallets:0,lines:[]};
  function preview(row:Charge,stop:Appointment){
    const plan=allocate([row],[stop]);
    classifyEmptyOakStops(plan,[row],[stop]);
    assert.equal(plan[truck].totalCents,44000);
    return freightReport(plan);
  }
  const report=preview(c,a);
  assert.deepEqual([report.assigned,report.held,report.periodOnlyCents],[0,0,44000]);
  assert.equal(report.periodOnly[0].ref,c.ref);
  assert.ok(!freightCsv(report,"pending").includes(c.ref));
  for(const stop of [{headerPallets:1},{tripId:"trip"},{completed:false},{rejected:true},{point:"SCK7"}])
    assert.equal(preview(c,{...a,...stop}).held,44000);
  assert.equal(preview({...c,reportedPallets:undefined},a).held,44000);
  assert.equal(preview({...c,trip:{day,trailer:"925",driver:"D",sequence:"1/2"}},a).held,44000);
});

test("absent paid SAV self pickups stay at period level; destination mismatches stay unresolved",()=>{
  const missing=sav([self],[]);
  assert.equal(missing.cost,self.cents);
  assert.equal(missing.freight[pickup].periodOnly?.[0].cents,self.cents);
  assert.equal(missing.freight[pickup].pending.length,0);
  const conflict=sav([self],[{...appt(self,1,1),point:"different"}]);
  assert.equal(conflict.freight[pickup].pending.length,1);
});

test("a -2 suffix falls back to the unique base container but never overrides an exact order",()=>{
  const base={container:"TRLU6801581",mbl:null,day:null,id:1};
  const exact={...base,container:base.container+"-2",id:2};
  const c={...charge("提柜",27000),container:exact.container,code:dray};
  assert.equal(prepareFreight([c],totals([c]),[base],[]).charges[0].container,base.container);
  assert.equal(prepareFreight([c],totals([c]),[base,exact],[]).charges[0].container,exact.container);
  const l=planSavLedger({start:day,end:day,shared:[],totals:totals([c]),charges:[c],cost:c.cents,expense:0},
    "test.xlsx",[{id:5,container:"C5",unload:day}],[{...base,mode:"direct_delivery"}],[]);
  assert.match(l.freight[dray].pending[0].reason,/直送柜/);
  assert.equal(l.freight[dray].periodOnly,undefined);
});

test("SAV direct delivery is removed once and used for that order only, never a destination-wide price",()=>{
  const c={...charge("EITU8081907",115000),point:"GA 30043",method:"私仓"};
  const a={...appt(c,1,1),lines:[{id:1,container:c.ref,mode:"direct_delivery",pickup:day,pallets:1}]};
  const points=new Map([[1,[c.point]]]);
  const l=sav([c],[a],points);
  assert.equal(l.cost,0);
  assert.equal(l.freight[truck].totalCents,0);
  assert.equal(l.directTransfers?.length,1);
  const estimate=(id:number)=>estimateSavDirect(day,[c.point],[],{id,container:c.ref},l.directTransfers);
  const quote=estimate(1);
  assert.ok("totalCents" in quote);
  assert.equal(quote.totalCents,188500);
  assert.ok("reason" in estimate(2));
  for(const m of [sav([c],[a]),sav([c,c],[a],points),sav([c],[{...a,tripId:"mixed"}],points)]){
    assert.equal(m.directTransfers,undefined);
    assert.ok(m.freight[truck].pending.length);
  }
});

test("OAK accepts normalized sheet/header variants, cached money and dates without losing explicit periods",()=>{
  const b=new ExcelJS.Workbook(),s=b.addWorksheet(" OAK 车队运输服务费—送目标仓点 ");
  s.addRows([["目 的 地",{richText:[{text:"ISA／"},{text:"预约号"}]},"价 格","趟次／卸序","送货日期"],
    ["T","1001","$1,100.25",new Date("2027-01-02T00:00:00Z"),"2027年1月3日"]]);
  const main=b.addWorksheet("汇总");
  main.addRow(["核算期间：","12月26日 到 1月25日"]);
  const period=readReportPeriod(main,1,2027);
  assert.deepEqual(period,{start:"2026-12-26",end:"2027-01-25"});
  const [c]=readFreightCharges(b,period,[{code:truck,amount:1100.25}])!.charges;
  assert.deepEqual([c.ref,c.cents,c.trip?.sequence,c.trip?.day],["1001",110025,"1/2",day]);
});
