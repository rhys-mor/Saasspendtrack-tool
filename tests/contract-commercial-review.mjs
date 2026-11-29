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

const pricingStart = '/* ---------------------------------------------------------------- Contract pricing evidence */';
const pricingEnd = '/* ---------------------------------------------------------------- deep extraction';
const pricing = section(html, pricingStart, pricingEnd);
assert.equal(pricing, section(extensions, pricingStart, pricingEnd));

const ctx = { state: { settings: { currency: 'USD' } } };
runInNewContext(section(html, '// -------- contract extractor --------', 'function extractTermLength') + pricing, ctx);
const value = (name, text) => {
  ctx.text = text;
  return runInNewContext(`${name}(text)`, ctx);
};

const ramp = `SKU Year Currency Quantity Extended total
CORE Year 1 USD 100 24000
CORE Year 2 USD 125 30000

CORE Year 3 USD 150 36000
SUP Year 2 EUR 1 4000
Grand Total: USD 90000 plus EUR 4000`;
const review = value('assessContractIngestion', ramp);
assert.deepEqual(JSON.parse(JSON.stringify(review.pricing.rows.map(row => [row.sku, row.period, row.currency, row.quantity, row.amount]))), [
  ['CORE', 'Year 1', 'USD', 100, 24000],
  ['CORE', 'Year 2', 'USD', 125, 30000],
  ['CORE', 'Year 3', 'USD', 150, 36000],
  ['SUP', 'Year 2', 'EUR', 1, 4000],
]);
const image = value('assessContractIngestion', 'SKU: SCAN\nCurrency: EUR\nQuantity: 85 seats\nGrand Total: EUR 10.200,50');
assert.equal(image.pricing.rows[0].amount, 10200.5);
assert.equal(image.pricing.rows[0].currency, 'EUR');
assert.equal(value('assessContractIngestion', 'Total: USD 24,000'), null);
assert.equal(value('assessContractIngestion', 'Total: GBP 24,000').pricing.currencies[0], 'GBP');

const malformed = value('assessContractIngestion', 'SKU | Currency | Quantity | Line total\nCORE | EUR | 100');
assert.equal(malformed.pricing.rows[0].amount, null);
assert.equal(malformed.pricing.rows[0].evidence, 'CORE | EUR | 100');

const automatic = 'This Agreement automatically renews unless either party gives sixty (60) days prior written notice.';
assert.equal(value('extractRenewalType', automatic).value, 'Auto-renew');
assert.match(value('extractRenewalType', automatic).snippet, /automatically renews/);
assert.equal(value('extractNoticePeriod', automatic).days, 60);
assert.equal(value('extractRenewalType', 'Any renewal term is subject to the published rates.'), null);
assert.equal(value('extractRenewalType', 'This Agreement shall not automatically renew.').value, 'Manual renewal');
assert.equal(value('extractRenewalType', 'Auto-renew: No').value, 'Manual renewal');
const conflict = 'The MSA requires 90 days prior written notice. An amendment requires notice of non-renewal at least 30 days prior to expiry.';
assert.equal(value('extractNoticePeriod', conflict), null);
assert.equal(value('assessContractIngestion', conflict).notice.confirmedDays, null);
assert.equal(value('assessContractIngestion', conflict).notice.candidates.map(item => item.days).sort().join(','), '30,90');

console.log('PASS: contract pricing preserves periods and currencies, and renewal review preserves evidence and conflicts');
