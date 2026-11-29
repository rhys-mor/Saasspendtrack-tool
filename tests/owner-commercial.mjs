import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sessionStorageId } from '../functions/_shared/session-token.js';
import { onRequestGet as page } from '../functions/owner-commercial.js';
import { onRequestGet as catalogue } from '../functions/api/commercial/catalogue.js';
import { onRequestGet as spend } from '../functions/api/commercial/spend.js';
import { onRequestPost as party } from '../functions/api/commercial/parties.js';
import { onRequestPost as product } from '../functions/api/commercial/products.js';
import { onRequestPost as contract } from '../functions/api/commercial/contracts.js';
import { onRequestPost as line } from '../functions/api/commercial/lines.js';

const db = new DatabaseSync(':memory:');
for (const file of ['schema.sql', 'migrations/013_commercial_catalogue.sql']) {
  db.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
}
const DB = {
  prepare(sql) {
    const statement = db.prepare(sql);
    const bind = (...args) => ({
      first: () => statement.get(...args),
      all: () => ({ results: statement.all(...args) }),
      run: () => ({ meta: statement.run(...args) }),
      readOnly: sql.trimStart().startsWith('SELECT')
    });
    return { ...bind(), bind };
  },
  async batch(statements) {
    db.exec('BEGIN');
    try {
      const result = statements.map(statement => statement.readOnly ? statement.all() : statement.run());
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
};

const owner = 'owner@example.invalid';
const other = 'other@example.invalid';
const env = { DB, PLATFORM_OWNER_EMAIL: owner, OWNER_COMMERCIAL_CATALOGUE_ENABLED: 'true' };
const ownerToken = 'a'.repeat(64);
const otherToken = 'b'.repeat(64);
const timestamp = Date.now();
for (const [email, account, token] of [[owner, 'a', ownerToken], [other, 'b', otherToken]]) {
  db.prepare('INSERT INTO users(email,created_at,trial_ends_at) VALUES(?,?,?)').run(email, timestamp, timestamp);
  db.prepare('INSERT INTO accounts(id,owner_email,created_at) VALUES(?,?,?)').run(account, email, timestamp);
  db.prepare("INSERT INTO memberships(email,account_id,role,status,created_at) VALUES(?,?,'owner','active',?)").run(email, account, timestamp);
  db.prepare('INSERT INTO sessions(id,email,created_at,expires_at) VALUES(?,?,?,?)').run(await sessionStorageId(token), email, timestamp, timestamp + 100000);
}

function call(handler, { token = ownerToken, body, settings = env } = {}) {
  const headers = token ? { Cookie: 'sst_session=' + token } : {};
  if (body) headers['Content-Type'] = 'application/json';
  const request = new Request('https://example.invalid/owner-commercial', {
    method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body)
  });
  return handler({request, env: settings});
}
for (const handler of [page, catalogue, spend, party, product, contract, line]) {
  assert.equal((await call(handler, { settings: { OWNER_COMMERCIAL_CATALOGUE_ENABLED: 'false' } })).status, 404);
  assert.equal((await call(handler, { token: '' })).status, 401);
  assert.equal((await call(handler, { token: otherToken })).status, 403);
}
const initialPage = await call(page);
assert.equal(initialPage.status, 200);
assert.match(initialPage.headers.get('Cache-Control'), /no-store/);
assert.match(await initialPage.text(), /Commercial catalogue/);

async function create(handler, body) {
  const response = await call(handler, { body });
  const result = await response.json();
  assert.equal(response.status, 201, JSON.stringify(result));
  return result.id;
}
const publisher = await create(party, { name: 'Apex Analytics', roles: ['publisher'] });
const reseller = await create(party, { name: 'Northbridge Solutions', roles: ['supplier', 'reseller'] });
const software = await create(product, { kind: 'product', name: 'Analytics Platform', publisherId: publisher });
const sku = await create(product, { kind: 'sku', name: 'Core seat', externalCode: 'AA-CORE', productId: software, unit: 'seat' });
const agreement = await create(contract, { reference: 'ORDER-001', supplierId: reseller, resellerId: reseller, startDate: '2027-01-01', endDate: '2027-12-31' });
await create(line, { contractId: agreement, skuId: sku, quantity: '100', unitPriceMinor: 24000, currency: 'USD', billingPeriod: 'annual' });
await create(line, { contractId: agreement, skuId: sku, quantity: '25', unitPriceMinor: 21000, currency: 'EUR', billingPeriod: 'annual' });
const read = await call(catalogue);
assert.equal(read.status, 200);
assert.match(read.headers.get('Cache-Control'), /no-store/);
const records = await read.json();
assert.equal(records.commercial_skus[0].external_code, 'AA-CORE');
assert.equal(records.commercial_products[0].publisher_id, publisher);
assert.equal(records.commercial_contracts[0].supplier_id, reseller);
assert.equal(records.commercial_contracts[0].reseller_id, reseller);
assert.deepEqual(records.commercial_purchase_lines.map(row=>row.currency).sort(), ['EUR', 'USD']);

db.prepare("UPDATE memberships SET status='suspended' WHERE email=?").run(owner);
assert.equal((await call(page)).status, 403);
assert.equal((await call(catalogue)).status, 403);
console.log('Owner-only commercial access and synthetic relation round-trip passed');
