import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';

async function main() {
  assert.equal(process.env.CASEBEE_TEST_MODE, 'true');
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert(database && /^casebee_link_test_[A-Za-z0-9_]+$/.test(database));
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(decodeURIComponent(url.pathname.slice(1)), database);
  const pool = new pg.Pool({connectionString: process.env.DATABASE_URL});
  try {
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database);
    assert.equal((await pool.query("SELECT to_regclass('public.cases') AS existing")).rows[0].existing, null);
    const sql = (file: string) => readFile(new URL(`../../../../database/migrations/${file}`, import.meta.url), 'utf8');
    for (const file of ['001_initial_schema.sql', '002_p4b_exclusion_source.sql', '003_p4b_gmail_skipped_messages.sql', '004_p6d_deliverables.sql', '005_p6d3_review_lifecycle.sql', '006_line_mvp.sql']) await pool.query(await sql(file));
    await pool.query("INSERT INTO customers(id,name,platform,contact_handle) VALUES ('legacy-customer','Legacy','Gmail','legacy@example.test')");
    await pool.query("INSERT INTO cases(id,code,customer_id,customer_name,title,platform,status,project_item,deliverables,deliverables_source) VALUES ('legacy-case','#LEGACY','legacy-customer','Legacy','Legacy','Gmail','需求確認中','Video','[]','user_confirmed')");
    await pool.query("INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id) VALUES ('legacy-message','Gmail','legacy@example.test','Legacy','Legacy',now(),'original-thread','legacy-case')");
    await pool.query("INSERT INTO ai_extractions(id,message_id,intent,case_status) VALUES ('legacy-extraction','legacy-message','Legacy','需求確認中')");
    for (const state of ['pending', 'applied', 'kept', 'edited']) await pool.query("INSERT INTO ai_review_items(id,message_id,case_id,field,status,source) VALUES ($1,'legacy-message','legacy-case','deliverables',$2,'conflict')", [`legacy-${state}`, state]);
    const tables: string[] = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((row) => row.tablename);
    const snapshot = async () => Promise.all(tables.map(async (table) => ({table, rows: (await pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows})));
    const before = await snapshot();
    for (let pass = 0; pass < 2; pass++) {
      await pool.query(await sql('007_cross_platform_links.sql'));
      const after = await snapshot();
      for (const entry of after) for (const row of entry.rows) {
        const fields = entry.table === 'ai_extractions' ? ['analysis_case_id', 'case_message_link_id'] : entry.table === 'ai_review_items' ? ['context_active', 'context_link_id'] : [];
        for (const field of fields) {assert.equal(row[field], null); delete row[field];}
      }
      assert.deepEqual(after, before);
      for (const table of ['customer_identity_links', 'case_message_links', 'cross_platform_link_history']) assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0);
    }
    console.log(JSON.stringify({ok: true, upgrade: '006 -> 007 twice', legacyRowsUnchanged: true, newMetadataNull: true, existingReviewStatusesPreserved: true}));
  } finally {await pool.end();}
}

main().catch((error) => {console.error(error); process.exitCode = 1;});
