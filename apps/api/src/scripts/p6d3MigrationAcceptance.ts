import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pool} from '../db/pool.js';

async function main() {
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert.equal(process.env.CASEBEE_TEST_MODE, 'true');
  assert(database?.startsWith('casebee_p6d3_'));
  assert.equal(new URL(process.env.DATABASE_URL!).pathname.slice(1), database);
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database);
  assert.equal((await pool.query("SELECT to_regclass('public.cases') AS existing")).rows[0].existing, null, 'Requires a fresh isolated DB');
  const sql = (file: string) => readFile(new URL(`../../../../database/migrations/${file}`, import.meta.url), 'utf8');
  for (const file of ['001_initial_schema.sql', '002_p4b_exclusion_source.sql', '003_p4b_gmail_skipped_messages.sql', '004_p6d_deliverables.sql']) await pool.query(await sql(file));
  await pool.query("INSERT INTO customers(id,name,platform,contact_handle) VALUES ('legacy-customer','Legacy','Manual','legacy@example.test')");
  await pool.query("INSERT INTO cases(id,code,customer_id,customer_name,title,platform,status,project_item) VALUES ('legacy-case','#LEGACY','legacy-customer','Legacy','Legacy','Manual','需求確認中','Video')");
  await pool.query("INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id) VALUES ('legacy-message','Manual','legacy','Legacy','Legacy',now(),'legacy-thread','legacy-case')");
  await pool.query("INSERT INTO ai_extractions(id,message_id,intent,case_status) VALUES ('legacy-extraction','legacy-message','Legacy','需求確認中')");
  for (const status of ['pending', 'applied', 'kept', 'edited']) {
    await pool.query("INSERT INTO ai_review_items(id,message_id,case_id,field,status,source) VALUES ($1,'legacy-message','legacy-case','deliverables',$2,'conflict')", [`legacy-${status}`, status]);
  }
  const tables = ['cases', 'messages', 'ai_extractions', 'ai_review_items'];
  const before = await Promise.all(tables.map(async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows));
  await pool.query(await sql('005_p6d3_review_lifecycle.sql'));
  await pool.query(await sql('005_p6d3_review_lifecycle.sql'));
  const after = await Promise.all(tables.map(async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows));
  for (const row of after[2]) for (const field of ['event_source', 'review_reason', 'review_item_ids']) {assert.equal(row[field], null); delete row[field];}
  for (const row of after[3]) for (const field of ['extraction_id', 'dedup_key']) {assert.equal(row[field], null); delete row[field];}
  assert.deepEqual(after, before);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname='idx_ai_review_items_dedup_key'")).rows[0].n, 1);
  console.log(JSON.stringify({ok: true, upgrade: '004 -> 005 twice', legacyRowsUnchanged: true, nullableMetadata: true, existingStatusesPreserved: true}));
}

main().catch((error) => {console.error(error); process.exitCode = 1;}).finally(() => pool.end());
