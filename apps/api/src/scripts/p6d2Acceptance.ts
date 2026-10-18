import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pool} from '../db/pool.js';
import {importMessage} from '../services/messageImportService.js';
import {extractMessage} from '../services/extractionService.js';
import {analyzeThreadAwareMessage} from '../services/threadContextService.js';
import {resolveReviewItem} from '../repositories/aiReviewRepository.js';
import {findCaseById, updateCaseFields, updateCaseFromReanalysis} from '../repositories/casesRepository.js';
import {normalizeDeliverables} from '@casebee/shared';

async function main() {
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert(process.env.CASEBEE_TEST_MODE === 'true' && database?.startsWith('casebee_p6d2_review_'));
  assert.equal(new URL(process.env.DATABASE_URL!).pathname.slice(1), database);
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database);
  for (const file of ['001_initial_schema.sql', '002_p4b_exclusion_source.sql', '003_p4b_gmail_skipped_messages.sql']) {
    await pool.query(await readFile(new URL(`../../../../database/migrations/${file}`, import.meta.url), 'utf8'));
  }
  await pool.query("INSERT INTO customers(id,name,platform,contact_handle) VALUES ('legacy-customer','Legacy','Manual','legacy@example.test')");
  await pool.query("INSERT INTO cases(id,code,customer_id,customer_name,title,platform,status,project_item) VALUES ('legacy-case','#LEGACY','legacy-customer','Legacy','Legacy','Manual','需求確認中','影片')");
  await pool.query("INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id) VALUES ('legacy-message','Manual','legacy','Legacy','Legacy',now(),'legacy-thread','legacy-case')");
  await pool.query("INSERT INTO ai_extractions(id,message_id,intent,case_status) VALUES ('legacy-extraction','legacy-message','一般訊息','需求確認中')");
  const snapshot = async () => (await pool.query("SELECT row_to_json(c) AS c, row_to_json(e) AS e FROM cases c CROSS JOIN ai_extractions e WHERE c.id='legacy-case' AND e.id='legacy-extraction'")).rows[0];
  const before = await snapshot();
  const migration = await readFile(new URL('../../../../database/migrations/004_p6d_deliverables.sql', import.meta.url), 'utf8');
  await pool.query(migration);
  await pool.query(migration);
  const after = await snapshot();
  for (const key of ['c', 'e']) {
    assert.equal(after[key].deliverables, null);
    assert.equal(after[key].deliverables_source, null);
    delete after[key].deliverables;
    delete after[key].deliverables_source;
  }
  assert.deepEqual(after, before);
  await pool.query(await readFile(new URL('../../../../database/migrations/005_p6d3_review_lifecycle.sql', import.meta.url), 'utf8'));
  assert.equal((await findCaseById('legacy-case'))?.deliverables, null);
  assert.deepEqual(normalizeDeliverables([]), []);
  assert.equal(normalizeDeliverables([{name: '', quantity: 3, unit: '支'}]), null);
  for (const [text, expected] of [
    ['需要 3 支品牌短影音', [{name: '品牌短影音', quantity: 3, unit: '支'}]],
    ['需要 2 支影片＋3 張封面', [{name: '影片', quantity: 2, unit: '支'}, {name: '封面', quantity: 3, unit: '張'}]],
    ['需要品牌文章', [{name: '品牌文章', quantity: null, unit: null}]],
    ['不需要 3 張封面，只需要 2 支影片', [{name: '影片', quantity: 2, unit: '支'}]],
    ['驗證碼 123456。預算 30000。2026/10/20。', null],
  ] as const) assert.deepEqual(extractMessage({senderName: 'Test', text}).deliverables, expected);
  const first = await importMessage({platform: 'Gmail', senderName: 'Test', senderId: 'p6d2@example.test', threadId: 'p6d2-test', text: '需要 3 支品牌短影音，預算 30000。'});
  assert.equal(first.case.deliverables?.[0].quantity, 3);
  const added = await importMessage({platform: 'Gmail', senderName: 'Test', senderId: 'p6d2@example.test', threadId: 'p6d2-test', text: '另外追加 3 張封面。'});
  assert.equal(added.case.deliverables?.length, 2);
  const change = await importMessage({platform: 'Gmail', senderName: 'Test', senderId: 'p6d2@example.test', threadId: 'p6d2-test', text: '改成 5 支品牌短影音。'});
  assert.equal(change.case.deliverables?.[0].quantity, 3);
  const review = change.reviewItems.find((item) => item.field === 'deliverables');
  assert(review);
  await resolveReviewItem(review.id, 'apply');
  const confirmed = await findCaseById(first.case.id);
  assert.equal(confirmed?.deliverables?.[0].quantity, 5);
  assert.equal(confirmed?.deliverables?.length, 2);
  await updateCaseFromReanalysis(first.case.id, first.extraction);
  assert.deepEqual((await findCaseById(first.case.id))?.deliverables, confirmed?.deliverables);
  for (const value of [null, []]) {
    const manual = await updateCaseFields(first.case.id, {deliverables: value});
    assert(manual);
    const inherited = await analyzeThreadAwareMessage({senderName: 'Test', text: '謝謝', existingCase: manual, ragEnabled: false});
    assert.deepEqual(inherited.result.extraction.deliverables, value);
    const proposed = await analyzeThreadAwareMessage({senderName: 'Test', text: '需要 2 支影片', existingCase: manual, ragEnabled: false});
    assert.deepEqual(proposed.result.extraction.deliverables, value);
    assert(proposed.result.needsHumanReview);
  }
  console.log(JSON.stringify({ok: true, migrationUpgrade: '003 -> 004 twice', legacyRowsUnchanged: true, acceptance: 'extraction, merge, review apply, manual null/[], reanalysis protection'}));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
