import assert from "node:assert/strict";
import test from "node:test";
import { expensePalletBreakdown, groupContainerExpenses, oakExpenseDisplayLine, type ExpenseDisplayLine } from "../lib/container-expense-groups";

const row=(key:string,accountCode:string,cents:number|null):ExpenseDisplayLine=>
  ({key,accountCode,label:key,basis:key,cents,category:"warehouse"});

test("按本柜排车板数计算单板均价，保留整车总板数与其余计入依据", () => {
  const line = { basis: "BESTWAY009 · 2386013417 · 排车板数 10/32 · 已送达 · 财务第 67 行", cents: 15688 };
  const result = expensePalletBreakdown(line)!;
  assert.deepEqual([result.container, result.total, result.averageUsd?.toFixed(2), result.basis],
    [10, 32, "15.69", "BESTWAY009 · 2386013417 · 已送达 · 财务第 67 行"]);
  const trip = "5 卸整趟 $1900.00 · 财务行 2、3、4、5、6";
  assert.deepEqual(expensePalletBreakdown({ basis: trip + " · 本柜排车板数 5/10", cents: 95000 }),
    { container: 5, total: 10, averageUsd: 190, basis: trip });
  assert.equal(expensePalletBreakdown({ basis: "按排车板数 1/2", cents: 0 })?.averageUsd, 0);
  assert.equal(expensePalletBreakdown({ basis: line.basis, cents: null })?.averageUsd, null);
  assert.equal(expensePalletBreakdown({ basis: "排车板数 0/32", cents: 0 })?.averageUsd, null);
  for (const basis of ["09/26-10/25 · 264 个拆柜均摊", "分摊权重 1/2", "排车板数 3/0", "排车板数 33/32"]) {
    assert.equal(expensePalletBreakdown({ basis, cents: 1316 }), null);
  }
});

for(const site of ["107","108"])test(site+": 分类不依赖显示名称，每一笔只汇总一次",()=>{
  const rows=[row("预约A",site+".2.2.1",5775),row("预约B",site+".2.2.1",6269),row("预约C",site+".2.2.1",3522),
    row("预约D",site+".2.2.1",2997),row("LTL免收",site+".2.3.1",0),row("卡板",site+".2.6",6128),
    row("人工",site+".2.4",38718),row("租金",site+".3.3",20077),row("送仓待核",site+".2.1.2",null)];
  const groups=groupContainerExpenses(rows);
  assert.deepEqual(groups.map(g=>[g.label,g.cents,g.pending]),[["运输配送",18563,1],["仓库作业",44846,0],["仓库运营",20077,0]]);
  assert.deepEqual(groups[0].items.map(i=>[i.label,i.count,i.cents]),[["卡派送仓",1,null],["Amazon 自提",4,18563],["LTL 零担",1,0]]);
  assert.deepEqual(groups.flatMap(g=>g.items.flatMap(i=>i.rows.map(l=>l.key))).sort(),rows.map(l=>l.key).sort());
});

test("直送报价、国内冲减和待核记录保持各自口径",()=>{
  const base={standardName:"支出",condition:"原始行 12",warehousePoint:"SCK8",unitAmount:900,quantity:1,matched:true};
  const lines=[
    oakExpenseDisplayLine({...base,key:"direct-container-base",category:"transport",amount:900}),
    oakExpenseDisplayLine({...base,key:"domestic-container-12",category:"domestic",amount:-12.34}),
    oakExpenseDisplayLine({...base,key:"domestic-share-pending",category:"domestic",matched:false,amount:0}),
    row("自定义","108.9.99",55)
  ];
  const groups=groupContainerExpenses(lines);
  assert.deepEqual(groups.map(g=>[g.items[0].label,g.cents,g.pending]),
    [["直送基础成本",90000,0],["其他仓库支出",55,0],["国内利润分成",-1234,1]]);
  assert.equal(groups[0].items[0].rows[0].basis,"原始行 12 · SCK8");
  assert.deepEqual(groupContainerExpenses([]),[]);
});
