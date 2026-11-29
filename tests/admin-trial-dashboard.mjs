import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequestGet as trials } from '../functions/api/admin/trials.js';
import { onRequestGet as page } from '../functions/admin/trials.js';
import { onRequestPut as save } from '../functions/api/data.js';
import { sessionStorageId } from '../functions/_shared/session-token.js';

const db = new DatabaseSync(':memory:');
for (const file of ['schema.sql', 'migrations/002_app_data_version.sql', 'migrations/005_usage_events.sql']) {
  db.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
}
const now = Date.now();
const owner = 'platform@example.test';
const workspaceOwner = 'trial@example.test';
const member = 'member@example.test';
const unprovisioned = 'signup@example.test';
const converted = 'paid@example.test';
const expired = 'lapsed@example.test';
for (const [email, status, ends] of [
  [owner, 'active', now], [workspaceOwner, 'trial', now + 60000], [member, 'trial', now + 60000],
  [unprovisioned, 'trial', now + 60000], [converted, 'active', now + 60000], [expired, 'trial', now - 5000],
]) {
  db.prepare('INSERT INTO users(email,status,created_at,trial_ends_at,paid_at) VALUES(?,?,?,?,?)')
    .run(email, status, now - 10000, ends, email === converted ? now - 3000 : null);
}
for (const [id, email] of [['cedar', workspaceOwner], ['paid', converted], ['lapsed', expired]]) {
  db.prepare('INSERT INTO accounts(id,name,owner_email,created_at) VALUES(?,?,?,?)').run(id, id + ' Pilot', email, now);
  db.prepare("INSERT INTO memberships(email,account_id,role,status,created_at) VALUES(?,?,'owner','active',?)").run(email, id, now);
}
db.prepare("INSERT INTO memberships(email,account_id,role,status,created_at) VALUES(?,?,'admin','active',?)").run(member, 'cedar', now);
db.prepare("INSERT INTO invites(token_hash,account_id,email,role,expires_at,created_at) VALUES('invite-secret','cedar','pending@example.test','member',?,?)")
  .run(now + 60000, now - 500);
const tokenByEmail = new Map();
for (const [character, email] of [['a', owner], ['b', workspaceOwner], ['c', member]]) {
  const token = character.repeat(64);
  tokenByEmail.set(email, token);
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(await sessionStorageId(token), email, now, now + 60000);
}
for (const [id, account, actor, event, stamp] of [
  ['a', 'cedar', 'actor-a', 'ai_completed', now - 1000],
  ['b', 'cedar', 'actor-a', 'subscription_saved', now - 2000],
  ['c', 'cedar', 'actor-b', 'login', now - 30],
  ['d', 'paid', 'actor-a', 'ai_completed', now - 2000],
  ['e', 'lapsed', 'actor-a', 'ai_completed', now - 2000],
]) db.prepare('INSERT INTO usage_events VALUES(?,?,?,?,?)').run(id, account, actor, event, stamp);

const DB = {
  prepare(sql) {
    const bind = (...args) => ({
      first: async () => db.prepare(sql).get(...args),
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => db.prepare(sql).run(...args),
    });
    return { ...bind(), bind };
  },
  batch: statements => Promise.all(statements.map(statement => statement.all())),
};
const env = { DB, PLATFORM_OWNER_EMAIL: owner, ADMIN_EMAILS: member, USAGE_HMAC_SECRET: 'test-only' };
const request = (email, path, options = {}) => new Request('https://example.test' + path, {
  ...options, headers: { ...(email ? { Cookie: 'sst_session=' + tokenByEmail.get(email) } : {}), ...options.headers },
});
const read = (path, email = owner, bindings = env) => trials({ request: request(email, '/api/admin/trials' + path), env: bindings });
assert.equal((await read('', null)).status, 401);
assert.equal((await read('', workspaceOwner)).status, 403);
assert.equal((await read('', member)).status, 403);
assert.equal((await read('', owner, { ...env, PLATFORM_OWNER_EMAIL: undefined })).status, 403);
assert.equal((await page({ request: request(null, '/admin/trials'), env })).status, 302);
assert.equal((await page({ request: request(workspaceOwner, '/admin/trials'), env })).status, 403);
assert.match(await (await page({ request: request(owner, '/admin/trials'), env })).text(), /Trial dashboard/);

const listing = await (await read('')).json();
assert.deepEqual(listing.totals, { active: 2, expired: 1, converted: 1 });
assert.equal(listing.trials.find(row => row.email === workspaceOwner).last_recorded_trial_action, now - 1000);
assert.equal(listing.trials.find(row => row.email === converted).last_recorded_trial_action, null);
assert.equal(listing.trials.find(row => row.email === expired).last_recorded_trial_action, null);
assert.equal((await (await read('?q=cedar&status=active')).json()).matched, 1);
assert.equal((await read('?page=-1')).status, 400);
assert.equal((await read('?signup=' + member)).status, 404);
assert.equal((await (await read('?signup=' + unprovisioned)).json()).activity, null);

const snapshot = { subscriptions: [
  { id: 'real', contract: { sourceHash: 'private-hash', ocrUsed: true, text: 'private-data' } },
  { id: 'manual' },
  { id: 'sample', fromPreset: true, hasPdf: true },
], invoices: [{ id: 'real-invoice' }, { id: 'sample-invoice', fromPreset: true }], employees: [{ id: 'employee-private' }] };
const write = (payload, revision) => save({
  request: request(workspaceOwner, '/api/data', { method: 'PUT', body: JSON.stringify(payload), headers: { 'If-Match': String(revision) } }),
  env,
});
assert.equal((await write(snapshot, 0)).status, 200);
assert.equal((await write(snapshot, 1)).status, 200);
assert.equal((await write(snapshot, 1)).status, 409);
const response = await read('?signup=' + workspaceOwner);
assert.equal(response.status, 200);
assert.match(response.headers.get('cache-control'), /no-store/);
const text = await response.text();
assert.doesNotMatch(text, /private-data|private-hash|employee-private|invite-secret|actor-a/);
const detail = JSON.parse(text);
assert.deepEqual(detail.inventory, { subscriptions: 2, subscriptionsWithContractTerms: 1,
  subscriptionsWithContractEvidence: 1, subscriptionsWithOcr: 1, activeSubscriptionsMissingEvidence: 1,
  invoices: 1, directoryEntries: 1 });
assert.deepEqual(detail.members.map(row => row.role), ['admin', 'owner']);
assert.equal(detail.invitations[0].status, 'pending');
assert.equal(detail.activity.active_actors, 2);
assert.equal(detail.activity.features.find(row => row.label.includes('new contract evidence')).actions, 1);
db.exec('DROP TABLE usage_events');
const withoutTelemetry = await (await read('?signup=' + workspaceOwner)).json();
assert.equal(withoutTelemetry.activity, null);
assert.equal(withoutTelemetry.inventory.invoices, 1);
assert.equal(withoutTelemetry.members.length, 2);
console.log('PASS: founder-only trial dashboard, real SQL, cohort boundaries, snapshot privacy, role inventory and telemetry fallback.');
