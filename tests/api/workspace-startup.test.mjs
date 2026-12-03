import assert from 'node:assert/strict';
import {test} from 'node:test';
import pg from 'pg';

process.env.NODE_ENV = 'production';
process.env.DATABASE_URL = 'postgresql://synthetic@127.0.0.1:1/casebee_test';

const cases = [
  {name: 'safe role and all tables', rows: [{role_status: 'safe', rls_count: 19}]},
  {name: 'superuser', rows: [{role_status: 'superuser', rls_count: 19}], failure: 'is a superuser'},
  {name: 'BYPASSRLS', rows: [{role_status: 'bypassrls', rls_count: 19}], failure: 'has BYPASSRLS'},
  {name: 'missing role', rows: [{role_status: null, rls_count: 19}], failure: 'was not found'},
  {name: 'unexpected role type', rows: [{role_status: true, rls_count: 19}], failure: 'invalid role status'},
  {name: 'empty result', rows: [], failure: 'invalid role status'},
  {name: 'invalid RLS count', rows: [{role_status: 'safe', rls_count: '19'}], failure: 'invalid RLS count'},
  {name: 'incomplete RLS', rows: [{role_status: 'safe', rls_count: 18}], failure: '18/19 required tables'},
  {name: 'catalog access denied', code: '42501', failure: 'catalog query'},
];

for (const [index, {name, rows, code, failure}] of cases.entries()) {
  test(`Workspace startup checks ${name}`, async ({mock}) => {
    const query = mock.method(pg.Pool.prototype, 'query', async () => {
      if (code) throw Object.assign(new Error('synthetic query error'), {code});
      return {rows};
    });
    // Reload the module to give each case its own cached startup check.
    const {assertWorkspaceSecurity, hasWorkspaceSecurity} = await import(`../../apps/api/dist/db/pool.js?case=${index}`);
    if (failure) {
      await assert.rejects(assertWorkspaceSecurity, {message: new RegExp(failure)});
      assert.equal(await hasWorkspaceSecurity(), false);
    } else {
      await assert.doesNotReject(assertWorkspaceSecurity);
      assert.equal(await hasWorkspaceSecurity(), true);
    }
    assert.equal(query.mock.callCount(), 1);
  });
}
