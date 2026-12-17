import assert from "node:assert/strict";
import test from "node:test";
import {destinationMetrics,nonAmazonPalletPercent,summarizeDestinations,type DestinationRow} from "../lib/container-destination-mix";
const row=(v:Partial<DestinationRow>={}):DestinationRow=>({detail:true,header:false,locationId:"1",label:"A",locationType:"amazon",received:1,estimated:8,volume:0.5,...v});

test("completion sums warehouse pallets before division and never double counts redelivery",()=>{
  for (const site of ["oak","sav"] as const) {
    const first = {...row({received:10}),completed:false,dispatched:13};
    const second = {...row({locationId:"2",received:null,estimated:20}),completed:false,dispatched:5};
    assert.deepEqual(destinationMetrics([first,second],site),
      {totalPallets:30,dispatchedPallets:15,completionPct:200,nonAmazonPct:0});
    assert.equal(destinationMetrics([first,{...second,completed:true}],site).completionPct,100);
    assert.equal(destinationMetrics([{...first,dispatched:0}],site).dispatchedPallets,0);
    assert.equal(destinationMetrics([{...first,dispatched:0}],site).completionPct,null);
    assert.equal(destinationMetrics([first,{...second,estimated:null}],site).dispatchedPallets,null);
    assert.equal(destinationMetrics([{...first,detail:false,header:true,completed:true}],site).completionPct,null);
  }
});

test("one destination is counted once across details, while all pallets and CBM are retained",()=>{
  const mix=summarizeDestinations([row(),row({received:4}),row({locationId:"2",label:"B",locationType:"walmart",received:2,volume:3}),
    row({locationId:"3",label:"C",locationType:"warehouse",received:null,estimated:3,volume:0.25})],"oak");
  assert.deepEqual(mix.groups.amazon,{pallets:5,volume:1,points:1});
  assert.deepEqual(mix.groups.other,{pallets:5,volume:3.25,points:2});
  assert.deepEqual(mix.all,{pallets:10,volume:4.25,points:3});assert.equal(mix.estimatedLines,1);
});
test("unknown type and missing destination remain unclassified, not silently non-Amazon or unique warehouses",()=>{
  const mix=summarizeDestinations([row({locationType:"other-new-type",label:"SCK8"}),row({locationId:null,label:null,locationType:null}),
    row({locationId:null,label:null,locationType:null,estimated:null,received:null,volume:0})],"sav");
  assert.deepEqual(mix.groups.other,{pallets:0,volume:0,points:0});
  assert.deepEqual(mix.groups.unknown,{pallets:2,volume:1,points:1});assert.deepEqual(mix.missing,{pallets:1,volume:1,points:2});
  assert.equal(mix.points.length,2);
});
test("direct header alone counts the destination but does not invent volume or pallets; empty unload has no mix",()=>{
  const mix=summarizeDestinations([row({detail:false,header:true})],"oak");
  assert.deepEqual(mix.all,{points:1,volume:0,pallets:0});assert.equal(mix.header,true);assert.equal(mix.details,0);
  assert.deepEqual(summarizeDestinations([row({detail:false})],"oak").points,[]);
  assert.equal(summarizeDestinations([row({received:0,estimated:10})],"oak").all.pallets,0);
});

test("list percent matches the displayed pallet share and preserves missing quantities",()=>{
  const percent=(rows:DestinationRow[])=>nonAmazonPalletPercent(summarizeDestinations(rows,"oak"));
  assert.equal(percent([row({received:2}),row({locationId:"2",locationType:"warehouse",received:null,estimated:1})]),33.3);
  assert.equal(percent([row()]),0);
  assert.equal(percent([row({received:0})]),null);
  assert.equal(percent([row(),row({locationId:"2",locationType:"warehouse",received:null,estimated:null})]),null);
});
test("only SAV groups Walmart with Amazon, across pallet, volume and unique destination counts",()=>{
  const walmart=row({locationId:"2",label:"WAL-ATL1",locationType:" Walmart ",received:2,volume:1});
  const rows=[row({received:4,volume:3}),walmart,walmart,row({locationId:"3",locationType:"warehouse",received:2,volume:5})];
  const sav=summarizeDestinations(rows,"sav"),oak=summarizeDestinations(rows,"oak");
  assert.deepEqual(sav.all,oak.all);
  assert.deepEqual(sav.groups.amazon,{pallets:8,volume:5,points:2});
  assert.deepEqual(sav.groups.other,{pallets:2,volume:5,points:1});
  assert.equal(sav.points.find(p=>p.label==="WAL-ATL1")?.kind,"amazon");
  assert.equal(nonAmazonPalletPercent(sav),20);
  assert.equal(nonAmazonPalletPercent(oak),60);
  assert.equal(nonAmazonPalletPercent(summarizeDestinations([walmart],"sav")),0);
  const header=summarizeDestinations([{...walmart,detail:false,header:true}],"sav");
  assert.equal(header.groups.amazon.points,1);
  assert.equal(nonAmazonPalletPercent(header),null);
});
