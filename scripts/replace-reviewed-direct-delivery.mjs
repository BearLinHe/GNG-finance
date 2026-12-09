// Register an explicitly confirmed historical quote in place of one reviewed ordinary delivery fee.
import assert from "node:assert/strict";
import pg from "pg";
import {directQuoteCents} from "../lib/oak-direct-quote.ts";

const [idText,container,invoice,version,destination,oldText,newText,flag]=process.argv.slice(2);
const id=Number(idText),old=Number(oldText),next=Number(newText);
assert.ok([id,old,next].every(n=>Number.isSafeInteger(n)&&n>0)&&container&&invoice&&version&&destination&&(!flag||flag==="--apply"));
const db=new pg.Client({connectionString:process.env.SYSTEM_DATABASE_URL,ssl:{rejectUnauthorized:true}});
await db.connect();
try{
  await db.query(flag?"begin":"begin read only");
  if(flag)await db.query("select pg_advisory_xact_lock(hashtext('oak_direct_container_cost'))");
  const row=(await db.query("select * from oak_direct_container_cost where order_id=$1"+(flag?" for update":""),[id])).rows[0];
  assert.ok(row&&row.container===container&&row.invoice===invoice&&row.destination===destination&&!row.before_unload,"订单身份或仓点不符");
  const rate=(await db.query(`select trip_cents as "tripCents",gate_cents as "gateCents",dray_cents as "drayCents",
    storage_cents as "storageCents",chassis_cents as "chassisCents",markup_percent as "markupPercent"
    from oak_direct_quote_rates join oak_direct_quote_sheets using(version) where version=$1 and destination=$2`,[version,destination])).rows[0];
  assert.ok(rate);assert.equal(directQuoteCents(rate),next,"报价与确认金额不同");
  const prior=(await db.query("select * from oak_direct_quote_applications where order_id=$1",[id])).rows[0];
  const originalFee={mode:"direct_delivery",lines:[{kind:"delivery",cents:old}]};
  if(prior){
    assert.equal(prior.version,version);assert.equal(prior.destination,destination);assert.equal(Number(prior.prior_cents),old);
    assert.deepEqual(prior.prior_reviewed_fees,originalFee);assert.equal(Number(row.cents),next);assert.equal(row.reviewed_fees,null);
  }else{
    assert.equal(Number(row.cents),old);assert.deepEqual(row.reviewed_fees,originalFee,"仅替换已确认的单笔普通派送费");
    if(flag){
      await db.query("alter table oak_direct_quote_applications add column if not exists prior_reviewed_fees jsonb");
      await db.query(`insert into oak_direct_quote_applications(order_id,version,destination,prior_cents,prior_reviewed_fees)
        values($1,$2,$3,$4,$5)`,[id,version,destination,old,row.reviewed_fees]);
      const changed=await db.query("update oak_direct_container_cost set cents=$2,reviewed_fees=null where order_id=$1 and cents=$3",[id,next,old]);
      assert.equal(changed.rowCount,1);
    }
  }
  await db.query("commit");
  console.log({container,oldCents:old,formulaCents:next,status:prior?"already applied":flag?"applied":"preview"});
}catch(e){await db.query("rollback");throw e;}finally{await db.end();}
