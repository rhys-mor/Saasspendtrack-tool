import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const extensions = readFileSync(new URL('../extensions.js', import.meta.url), 'utf8');
function section(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}

const start = 'function contractDocumentMissing(';
const end = "document.addEventListener('click', event => {";
const code = section(html, start, end);
assert.equal(code, section(extensions, start, end));
const manual = { id: 'manual', name: 'Manual vendor', cost: 0, cycle: 'monthly', owner: { email: 'Owner@Example.invalid' } };
const pasted = { id: 'pasted', contract: { noticeDays: 60 } };
const sample = { id: 'sample', fromPreset: true };
const paused = { id: 'paused', active: false };
const priorUpload = { id: 'uploaded', contract: { sourceHash: 'sha256:old' } };
const context = {
  state: { subscriptions: [manual, pasted, sample, paused, priorUpload] },
  escapeHtml: String,
  formatMoney: value => '$' + value,
  monthlyCost: sub => sub.cost,
};
runInNewContext(code + section(html, 'function resolveContractImport(', 'function ingestContractAsDraft('), context);

const evaluate = source => runInNewContext(source, context);
assert.equal(evaluate("missingContractSubscriptions().map(sub => sub.id).join(',')"), 'manual,pasted');
assert.equal(evaluate("contractRemindersForOwner('owner@example.invalid').map(sub => sub.id).join(',')"), 'manual');
assert.equal(evaluate("contractRemindersForOwner('').map(sub => sub.id).join(',')"), 'pasted');
assert.match(evaluate('manualSubscriptionDetails(state.subscriptions[0])'), /Cost.*\$0/);
assert.equal(evaluate("resolveContractImport('Inferred vendor', { targetSubId: 'manual', sourceHash: 'sha256:test' }).sub.id"), 'manual');
assert.throws(() => evaluate("resolveContractImport('Inferred vendor', { targetSubId: 'deleted' })"), /no longer exists/);

manual.contract = { sourceHash: 'sha256:test' };
assert.equal(evaluate("contractRemindersForOwner('owner@example.invalid').length"), 0);
assert.equal(evaluate("resolveContractImport('Inferred vendor', { targetSubId: 'manual', sourceHash: 'sha256:test' }).kind"), 'exact');

console.log('PASS: contract reminders follow active subscriptions and disappear when the exact record receives a source');
