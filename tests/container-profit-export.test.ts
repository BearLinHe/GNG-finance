import test from "node:test";
import assert from "node:assert/strict";
import {Workbook} from "exceljs";
import {exportFreight,allProfitExportRows,type ProfitExportRow} from "../lib/container-profit-export";
import {buildProfitWorkbook} from "../lib/profit-export-workbook";

const line=(accountCode:string,basis:string,cents:number|null)=>({accountCode,basis,cents});
const freight=exportFreight([line("108.2.1.2","5 卸整趟 $1900 · 本柜排车板数 5/20",47500),
  line("108.2.1.2","排车板数 2/10",2000),line("108.2.2.1","排车板数 1/25",3300),line("108.2.1.1","提柜",27500)]);
const row:ProfitExportRow={id:1,container:"TEST123",customer:"示例",business:"拆柜",nonAmazonPct:25.1,
  income:200,expense:250,profit:-50,freight};
test("export uses charged own pallets and cents by channel; excludes dray and never substitutes manual weights",()=>{
  assert.deepEqual(freight,{truck:{pallets:7,cents:49500},pickup:{pallets:1,cents:3300}});
  assert.deepEqual(exportFreight([line("107.2.1.2","分摊权重 1/2",1000),line("107.2.2.1","待核",null)]),
    {truck:{pallets:null,cents:1000},pickup:{pallets:null,cents:null}});
});
test("all pages are included exactly once or no file is produced",async()=>{
  assert.deepEqual((await allProfitExportRows(async p=>({rows:[{...row,id:p}],totalCount:3}))).map(r=>r.id),[1,2,3]);
  await assert.rejects(allProfitExportRows(async()=>({rows:[row],totalCount:2})),/发生变化/);
  await assert.rejects(allProfitExportRows(async p=>({rows:p===1?[row]:[],totalCount:2})),/数量已变化/);
});
test("one-sheet workbook round-trips numeric percentages, negative results, per-pallet prices and pending blanks",async()=>{
  const book=buildProfitWorkbook("SAV 拆柜单柜盈亏","预览 · 未入账",[row,{...row,id:2,nonAmazonPct:null,profit:null,
    freight:exportFreight([line("107.2.1.2","人工指定柜号",98000)])}],"sav");
  const reopened=new Workbook();await reopened.xlsx.load(await book.xlsx.writeBuffer());
  assert.equal(reopened.worksheets.length,1);const s=reopened.worksheets[0];
  assert.equal(s.getCell("C3").text,"非 Amazon/Walmart 占比（按板数）");
  assert.equal(buildProfitWorkbook("OAK","",[row]).worksheets[0].getCell("C3").text,"非 Amazon 占比（按板数）");
  assert.equal(s.rowCount,5);assert.equal(s.getCell("C4").value,0.251);assert.equal(s.getCell("C4").numFmt,"0.0%");
  assert.equal(s.getCell("G4").value,-50);assert.equal(s.getCell("H4").value,7);assert.equal(s.getCell("I4").value,495);
  assert.equal(s.getCell("J4").formula,"I4/H4");assert.equal(s.getCell("J4").result,495/7);
  assert.equal(s.getCell("L4").value,33);assert.equal(s.getCell("C5").value,null);assert.equal(s.getCell("G5").value,null);
  assert.equal(s.getCell("H5").value,null);assert.equal(s.getCell("I5").value,980);assert.equal(s.getCell("J5").value,null);
  assert.equal(s.getCell("N5").value,"待核算");assert.match(s.getCell("O5").text,/卡派板数不详/);
});
