import assert from "node:assert/strict";
import test from "node:test";
import { savBillingScope, savUnloadScope } from "../lib/sav-order-scope";
import { Client } from "pg";

// Only the predicates are exercised; this query reads no real orders.
test("SAV container scope ignores warehouse IDs and keeps direct/invalid orders out of unload costs",
  { skip: !process.env.TEST_POSTGRES_URL }, async t => {
    const client = new Client({connectionString:process.env.TEST_POSTGRES_URL});
    await client.connect();
    t.after(()=>client.end());
    const {rows} = await client.query<{
      id:number; billable:boolean; unload:boolean;
    }>(`with o(id,warehouse_id,order_number,operation_mode,status) as (values
        (1,1,'BOX1','unload','pending'),(2,1000,'BOX2','unload','pending'),
        (3,null,'BOX3','unload',null),(4,42,'BOX4','direct_delivery','pending'),
        (5,1,'BOX5','unload',' Canceled '),(6,1000,'BOX6','unload','archived'),
        (7,1,'  ','unload','pending'),(8,1000,'BOX8','unload','voided'))
      select id,${savBillingScope} billable,${savUnloadScope} as unload from o order by id`);
    assert.deepEqual(rows.filter(r=>r.billable).map(r=>r.id),[1,2,3,4]);
    assert.deepEqual(rows.filter(r=>r.unload).map(r=>r.id),[1,2,3]);
  });
