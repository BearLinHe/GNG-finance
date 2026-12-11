import test from "node:test";
import assert from "node:assert/strict";
import { buildFreightPlan, dray, truck, pickup, type Appointment, type Charge } from "../lib/warehouse-freight-plan";
import { freightReport } from "../lib/warehouse-freight-report";

const charge:Charge={code:truck,row:2,ref:"ISA001",cents:101,point:"SCK8"};
const trip:Appointment={id:"1",ref:"ISA001",method:"卡派",point:"SCK8",enabled:true,completed:true,rejected:false,
  lines:[{id:10,container:"A",pallets:1},{id:10,container:"A",pallets:1},{id:20,container:"B",pallets:1}]};
test("分板合并同柜行，分币守恒，重复运行生成同一分柜快照",()=>{
  const run=(a:Appointment)=>buildFreightPlan([charge],{[truck]:101},[],[a]);
  const plan=run(trip);assert.deepEqual(plan,run({...trip,lines:[...trip.lines].reverse()}));
  assert.deepEqual(freightReport(plan).containers.map(r=>[r.container,r.total]),[["A",67],["B",34]]);
  const tie=run({...trip,lines:trip.lines.slice(1).reverse()});
  assert.equal(tie[truck].byOrder[10][0].cents,51);
});
test("实际源订单认定提还柜；每种操作单计，无唯一订单只待核",()=>{
  const c={...charge,code:dray,container:"A",mbl:"x",orderDay:"2026-10-01"};
  const orders=[{id:1,container:"A",mbl:"x",day:c.orderDay},{id:2,container:"A",mbl:"y",day:c.orderDay}];
  const g=buildFreightPlan([{...c,leg:"提柜"},{...c,leg:"还柜"},{...c,leg:"提柜",container:"Z"}],{[dray]:303},orders,[])[dray];
  assert.equal(g.byOrder[1].length,2);assert.equal(g.pending[0].cents,101);
});
test("重复收费行、错仓、错方式、多个候选以及不完整排车行不能分柜",()=>{
  for(const appointments of [[],[{...trip,point:"SCK1"}],[{...trip,method:"自提"}],
    [trip,{...trip,id:"2",completed:false}],[{...trip,lines:[]}],[{...trip,lines:[...trip.lines,{id:null,container:null,pallets:2}]}],
    [{...trip,enabled:false},{...trip,id:"2",enabled:false}],
    [{...trip,lines:[{id:10,container:"A",pallets:0}]}]]){
    const report=freightReport(buildFreightPlan([charge],{[truck]:101},[],appointments));
    assert.equal(report.assigned,0);assert.equal(report.held,101);
  }
  const repeated=buildFreightPlan([charge,{...charge,row:3}],{[truck]:202},[],[trip]);
  assert.equal(repeated[truck].pending.length,2);
  assert.throws(()=>buildFreightPlan([charge],{[truck]:200},[],[trip]),/科目相差/);
});
test("两类已列费预约都按明细分，停用或未送达不阻止分柜，也不伪称送达",()=>{
  for(const [code,method] of [[truck,"卡派"],[pickup,"自提"]]){
    for(const enabled of [true,false]){
      const a={...trip,enabled,method,completed:false};
      const g=buildFreightPlan([{...charge,code}],{[code]:101},[],[a,{...a,id:"2",lines:[]}])[code];
      assert.equal(g.pending.length,0);assert.equal(g.byOrder[10][0].cents,67);
      const basis=g.byOrder[20][0].basis;
      assert.match(basis,/未确认送达/);assert.doesNotMatch(basis,/已送达/);
      assert.equal(basis.includes("预约已停用"),!enabled);
    }
  }
});
test("已列费取消趟次按排车明细总板数分摊整笔金额",()=>{
  const lines=[1,1,2,1,3,6,1,1].map((pallets,i)=>({id:i+1,container:"C"+i,pallets}));
  const g=buildFreightPlan([{...charge,cents:61200}],{[truck]:61200},[],[{...trip,completed:false,lines}])[truck];
  assert.deepEqual(Object.values(g.byOrder).map(x=>x[0].cents),[3825,3825,7650,3825,11475,22950,3825,3825]);
});
test("自提拒收已收费且送达完成仍按排车板数计费，保留付款依据",()=>{
  const c={...charge,code:pickup,invoiceId:"paid-01"}, a={...trip,method:"自提",rejected:true};
  const g=buildFreightPlan([c],{[pickup]:101},[],[a,{...a,id:"2",enabled:false}])[pickup];
  assert.equal(g.pending.length,0);assert.match(g.byOrder[20][0].basis,/拒收收费/);
  assert.equal(g.byOrder[20][0].invoiceId,"paid-01");
});

const paidPickup:Charge[]=[
  {...charge,code:pickup,row:51,cents:17440,invoiceId:"I51",paidAt:"2026-09-10T11:06:16.212+08:00[Asia/Shanghai]"},
  {...charge,code:pickup,row:135,cents:41997,invoiceId:"I135",paidAt:"2026-08-26"}
];
const pickupTrip={...trip,method:"自提",completed:false,rejected:true};
function oakPickup(rows:Charge[],appointments:Appointment[]=[pickupTrip]){
  return buildFreightPlan(rows,{[pickup]:rows.reduce((s,r)=>s+r.cents,0)},[],appointments,{combinePaidPickupInvoices:true})[pickup];
}
test("OAK pools distinct paid invoices and counts one pallet split per pickup appointment",()=>{
  const single=oakPickup(paidPickup,[{...pickupTrip,lines:[{id:10,container:"A",pallets:27}]}]);
  assert.equal(single.pending.length,0);assert.equal(single.byOrder[10].length,1);
  const line=single.byOrder[10][0];
  assert.equal(line.cents,59437);assert.match(line.basis,/27\/27/);
  assert.deepEqual(line.payments,paidPickup.map(({row,cents,invoiceId,paidAt})=>({row,cents,invoiceId,paidAt})));
  // Two one-cent invoices split across two equal containers: pool first to avoid a two-cent rounding bias.
  const small=paidPickup.map(r=>({...r,cents:1})),equal={...pickupTrip,lines:trip.lines.slice(1)};
  const run=()=>oakPickup(small,[equal]);
  assert.deepEqual(Object.values(run().byOrder).map(xs=>xs.map(x=>x.cents)),[[1],[1]]);
  assert.deepEqual(run(),run());
  assert.equal(buildFreightPlan(paidPickup,{[pickup]:59437},[],[pickupTrip])[pickup].pending.length,2);
});
test("OAK keeps each invoice pending when the group lacks unique paid evidence or an unambiguous dispatch",()=>{
  for(const change of [{invoiceId:" i51 "},{invoiceId:""},{paidAt:""},{paidAt:"unpaid"},{cents:0},
    {point:"SCK1"},{issue:"数据不完整"}]){
    const rows=[paidPickup[0],{...paidPickup[1],...change}],g=oakPickup(rows);
    assert.deepEqual(g.byOrder,{});assert.deepEqual(g.pending.map(p=>[p.row,p.cents]),rows.map(r=>[r.row,r.cents]));
  }
  for(const appointments of [[],[pickupTrip,{...pickupTrip,id:"2"}]]){
    const g=oakPickup(paidPickup,appointments);
    assert.equal(g.pending.length,2);assert.deepEqual(g.byOrder,{});
  }
});
