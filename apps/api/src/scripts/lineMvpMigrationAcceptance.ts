import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';

async function main() {
  // Do not import the application's dotenv-loading pool before validating the caller.
  assert.equal(process.env.CASEBEE_TEST_MODE, 'true', 'Requires CASEBEE_TEST_MODE=true');
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert(database && /^casebee_line_test_[A-Za-z0-9_]+$/.test(database), 'Requires CASEBEE_TEST_DATABASE_ID prefix casebee_line_test_');
  const connectionString = process.env.DATABASE_URL;
  assert(connectionString, 'Requires an explicit DATABASE_URL');
  const url = new URL(connectionString);
  assert(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.equal(decodeURIComponent(url.pathname.slice(1)), database, 'DATABASE_URL must name the isolated database');
  const pool = new pg.Pool({connectionString});
  try {
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database, 'Verify database before any writes');
    const existing = await pool.query(`SELECT n.nspname, c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND n.nspname NOT LIKE 'pg_temp%' AND c.relkind IN ('r','p','v','m','S','f')`);
    assert.equal(existing.rows.length, 0, 'Requires an empty database; parent owns creation and disposal');
    const sql = (file: string) => readFile(new URL(`../../../../database/migrations/${file}`, import.meta.url), 'utf8');
    for (const file of ['001_initial_schema.sql', '002_p4b_exclusion_source.sql', '003_p4b_gmail_skipped_messages.sql', '004_p6d_deliverables.sql', '005_p6d3_review_lifecycle.sql']) {
      await pool.query(await sql(file));
    }
    await pool.query(`INSERT INTO platform_connections(id,platform,account_email,access_token,refresh_token)
      VALUES ('legacy-gmail','Gmail','synthetic@example.test','synthetic-access','synthetic-refresh')`);
    await pool.query(`INSERT INTO customers(id,name,platform,contact_handle)
      VALUES ('legacy-customer','Synthetic Legacy','Gmail','synthetic@example.test')`);
    await pool.query(`INSERT INTO cases(id,code,customer_id,customer_name,title,platform,status,project_item)
      VALUES ('legacy-case','#LINE-LEGACY','legacy-customer','Synthetic Legacy','Synthetic Legacy','Gmail',$1,'Video')`, ['\u9700\u6c42\u78ba\u8a8d\u4e2d']);
    await pool.query(`INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id,raw_payload)
      VALUES ('legacy-message','Gmail','synthetic@example.test','Synthetic Legacy','Synthetic legacy text',
      '2026-10-18T12:00:00Z','legacy-thread','legacy-case','{"synthetic":true}')`);
    await pool.query(`INSERT INTO ai_extractions(id,message_id,intent,case_status,event_source,review_reason,review_item_ids)
      VALUES ('legacy-extraction','legacy-message','Synthetic',$1,'import','synthetic legacy review','[]')`, ['\u9700\u6c42\u78ba\u8a8d\u4e2d']);
    for (const status of ['pending', 'applied', 'kept', 'edited']) {
      await pool.query(`INSERT INTO ai_review_items(id,message_id,case_id,field,status,source,extraction_id,dedup_key)
        VALUES ($1,'legacy-message','legacy-case','deliverables',$2,'conflict','legacy-extraction',$1)`, [`legacy-${status}`, status]);
    }
    // Snapshot every original table, including empty ones, so unrelated migration writes also fail.
    const tables: string[] = (await pool.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`)).rows.map(row => row.tablename);
    const snapshot = () => Promise.all(tables.map(async table => ({table, rows: (await pool.query(`SELECT * FROM "${table.replaceAll('"', '""')}" ORDER BY id`)).rows})));
    const before = await snapshot();
    const nullable: Record<string, string[]> = {
      platform_connections: ['external_account_id'],
      customers: ['connection_id', 'external_sender_id'],
      messages: ['connection_id', 'external_message_id', 'external_event_id', 'conversation_type', 'external_conversation_id'],
    };
    for (let pass = 1; pass <= 2; pass++) {
      await pool.query(await sql('006_line_mvp.sql'));
      const after = await snapshot();
      for (const entry of after) for (const row of entry.rows) for (const column of nullable[entry.table] ?? []) {
        assert.equal(row[column], null, `${entry.table}.${column} must remain null (pass ${pass})`);
        delete row[column];
      }
      assert.deepEqual(after, before, `All legacy fields unchanged after migration 006 pass ${pass}`);
      for (const [table, columns] of Object.entries(nullable)) for (const column of columns) {
        const metadata = await pool.query(`SELECT is_nullable FROM information_schema.columns
          WHERE table_schema='public' AND table_name=$1 AND column_name=$2`, [table, column]);
        assert.equal(metadata.rows.length, 1);
        assert.equal(metadata.rows[0].is_nullable, 'YES', `${table}.${column} must be nullable`);
      }
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM line_webhook_events')).rows[0].n, 0);
      for (const index of ['idx_customers_connection_sender', 'idx_messages_connection_external', 'idx_messages_connection_thread', 'idx_line_webhook_retry']) {
        assert.equal((await pool.query(`SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname='public' AND indexname=$1`, [index])).rows[0].n, 1, index);
      }
    }
    console.log(JSON.stringify({ok: true, acceptance: 'mock/signed local HTTP migration prerequisite', database,
      upgrade: '001..005 with synthetic Gmail legacy rows -> 006 twice', legacyRowsUnchanged: true,
      newColumnsNull: true, inboxEmpty: true, indexesExist: true, reviewStatuses: ['pending', 'applied', 'kept', 'edited']}, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch(error => {console.error(error); process.exitCode = 1;});
