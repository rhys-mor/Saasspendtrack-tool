import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequestGet as trials } from '../functions/api/admin/trials.js';
import { onRequestGet as page } from '../functions/admin/trials.js';
import { onRequestPut as save } from '../functions/api/data.js';
import { sessionStorageId } from '../functions/_shared/session-token.js';

const db = new DatabaseSync(':memory:');
for (const file of ['schema.sql', 'migrations/002_app_data_version.sql', 'migrations/005_usage_events.sql', 'migrations/009_payment_ledger.sql']) {
  db.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
}
const now = Date.now();
const owner = 'platform@example.test';
const workspaceOwner = 'trial@example.test';
const member = 'member@example.test';
const unprovisioned = 'signup@example.test';
const converted = 'paid@example.test';
const expired = 'lapsed@example.test';
const paidEnded = 'paid-ended@example.test';
const legacy = 'legacy@example.test';
const complimentary = 'access-only@example.test';
for (const [email, status, ends] of [
  [owner, 'active', now], [workspaceOwner, 'trial', now + 60000], [member, 'trial', now + 60000],
  [unprovisioned, 'trial', now + 60000], [converted, 'active', now + 60000], [expired, 'trial', now - 5000],
  [paidEnded, 'active', now - 5000], [legacy, 'active', now + 60000], [complimentary, 'active', now + 60000],
]) {
  db.prepare('INSERT INTO users(email,status,created_at,trial_ends_at,paid_at) VALUES(?,?,?,?,?)')
    .run(email, status, now - 10000, ends, email === converted ? now - 3000 : null);
}
db.prepare("UPDATE users SET amount_paid=100000, currency='USD', paid_at=? WHERE email=?").run(now - 2000, legacy);
for (const [id, email, amount, currency, recorded, until] of [
  ['cedar_paid_first', converted, 200000, 'USD', now - 4000, now + 90_000],
  ['cedar_paid_second', converted, 210000, 'USD', now - 3000, now + 100_000],
  ['expired_paid', paidEnded, 80000, 'INR', now - 6000, now - 4000],
  ['founder_paid', owner, 90000, 'USD', now - 9000, now + 100_000],
]) db.prepare("INSERT INTO payment_ledger VALUES(?, 'private-link', ?, 'standard', ?, ?, ?, ?)")
  .run(id, email, amount, currency, recorded, until);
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
  ['f', 'paid', 'actor-paid', 'renewal_reviewed', now - 3500],
  ['g', 'paid', 'actor-trial', 'ai_completed', now - 5000],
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
assert.match(await (await page({ request: request(owner, '/admin/trials'), env })).text(), /Customer dashboard/);

const listing = await (await read('')).json();
assert.deepEqual(listing.totals, { active: 2, expired: 1, paid: 2, paid_ended: 1, access_only: 1 });
assert.equal(listing.trials.find(row => row.email === workspaceOwner).last_recorded_trial_action, now - 1000);
assert.equal(listing.trials.find(row => row.email === converted).last_recorded_trial_action, now - 5000);
assert.equal(listing.trials.find(row => row.email === converted).last_recorded_action, now - 2000);
assert.deepEqual(listing.overview.conversion, { decided: 4, paid: 3 });
assert.deepEqual(listing.overview.paidEngagement, { workspaces: 1, actors: 2 });
assert.equal(listing.overview.renewalsDue, 1);
assert.deepEqual(listing.overview.pipeline, { new_accounts: 7, trials_ending: 2, trials_without_sign_in: 2 });
assert.deepEqual(listing.overview.paymentsByCurrency, [
  { currency: 'INR', payments: 1, total: 80000, recent: 80000 },
  { currency: 'USD', payments: 2, total: 410000, recent: 410000 },
]);
assert.equal((await (await read('?status=paid_ended')).json()).trials[0].email, paidEnded);
assert.deepEqual((await (await read('?status=renewal_due')).json()).trials.map(row => row.email), [converted]);
const paidResponse = await read('?days=7&signup=' + converted);
const paidText = await paidResponse.text();
assert.doesNotMatch(paidText, /private-link|cedar_paid_first|cedar_paid_second|actor-paid|actor-trial/);
const paidDetail = JSON.parse(paidText);
assert.equal(paidDetail.activity.active_actors, 1);
assert.equal(paidDetail.paidActivity.active_actors, 2);
assert.equal(paidDetail.trial.paid_since, now - 4000);
assert.equal(paidDetail.trial.paid_until, now + 100000);
assert.equal(paidDetail.billing.length, 2);
const legacyDetail = await (await read('?signup=' + legacy)).json();
assert.equal(legacyDetail.trial.billing_source, 'legacy');
assert.equal(legacyDetail.trial.paid_until, null);
assert.equal(legacyDetail.billing[0].amount, 100000);
assert.equal((await read('?days=8')).status, 400);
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
assert.equal((await (await read('')).json()).overview.paidEngagement, null);
console.log('PASS: founder-only customer dashboard, trial and paid usage, access expiry, separated currencies, snapshot privacy and telemetry fallback.');
