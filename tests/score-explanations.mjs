import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const mirror = readFileSync(new URL('../extensions.js', import.meta.url), 'utf8');
function section(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}
const helpers = source => section(source, 'function scoreAttributes(', '/* One fixed tooltip');
assert.equal(helpers(html), helpers(mirror));
const score = section(html, 'const RISK_DIMS = [', 'function scoreAttributes(');
const sandbox = {
  state: { invoices: [] },
  customerIndustry: () => 'generic',
  monthlyCost: () => 0,
  consumption: () => null,
};
runInNewContext(score + helpers(html), sandbox);
const explanation = runInNewContext(`
  overallRiskExplanation(scoreContract({
    cost: 0,
    contract: { autoRenew: true, noticeDays: 30 },
  }))
`, sandbox);
assert.match(explanation, /Round\(280 ÷ 8\) = 35/);
assert.match(explanation, /55 points · No limitation-of-liability/);
assert.match(explanation, /35 points · Governing law not extracted/);
assert.match(explanation, /Usage: 10\/100.*default.*10/);
const playbook = runInNewContext(`playbookScoreExplanation({
  score: 50,
  results: [
    { label: 'Renewal', state: 'match', expected: 'contains auto', actual: 'Auto-renew' },
    { label: 'Notice', state: 'deviation', expected: '≤ 60', actual: 90 },
    { label: 'Price cap', state: 'na' }
  ]
})`, sandbox);
assert.match(playbook, /round\(1 matched ÷ 2 required × 100\) = 50%/);
assert.match(playbook, /Notice: Deviation. Required: ≤ 60. Saved: 90/);
assert.doesNotMatch(playbook, /Price cap/);
console.log('PASS: score explanations match rollups, rule points, fallback values and required clause results');
