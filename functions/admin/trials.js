import { requirePlatformOwner } from '../_shared/platform-owner.js';

export async function onRequestGet({ request, env }) {
  const gate = await requirePlatformOwner(request, env);
  if (gate.response?.status === 401) return new Response(null, {
    status: 302, headers: { Location: '/?mode=login', 'Cache-Control': 'private, no-store' },
  });
  if (gate.response) return gate.response;

  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Customer dashboard | SaaS Spend Track</title>
<style nonce="${nonce}">
  :root { color-scheme: light; font: 15px/1.5 system-ui,sans-serif; color: #12241d; background: #f4f7f5; }
  * { box-sizing: border-box; }
  body { margin: 0; }
  main { max-width: 1140px; margin: auto; padding: clamp(16px,4vw,42px); }
  h1 { margin: 14px 0 4px; } h2 { margin: 0 0 10px; } h3 { margin: 24px 0 8px; }
  p { margin: 0 0 12px; color: #455a50; }
  a, .link { color: #135c3d; }
  .summary { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit,minmax(140px,1fr)); margin: 22px 0; }
  .metric, .panel { border: 1px solid #ccd8d1; background: #fff; border-radius: 12px; padding: 16px; }
  .metric { margin: 0; }
  .metric dd { margin: 0; font-size: 25px; font-weight: 700; }
  .panel { margin-bottom: 18px; }
  .controls { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; margin: 14px 0; }
  label { display: grid; gap: 4px; }
  input, select, button { font: inherit; color: inherit; border: 1px solid #a7b9af; border-radius: 7px; background: #fff; padding: 6px 10px; }
  button { cursor: pointer; }
  button:disabled { cursor: default; opacity: .55; }
  .link { border: 0; padding: 0; background: transparent; text-decoration: underline; text-align: left; }
  .table-wrap { overflow: auto; }
  table { width: 100%; border-collapse: collapse; margin: 6px 0; }
  th, td { text-align: left; padding: 9px; border-bottom: 1px solid #dce6e0; }
  th { white-space: nowrap; }
  td { overflow-wrap: anywhere; }
  :focus-visible { outline: 2px solid #177a50; outline-offset: 3px; }
</style>
</head>
<body><main>
<a href="/">Back to SaaS Spend Track</a>
<h1>Customer dashboard</h1>
<p>Trials, paid customers, adoption, billing and team access.</p>
<dl class="summary" id="totals"></dl>
<section class="panel" id="billing" aria-labelledby="billing-title">
<h2 id="billing-title">Payments by currency</h2>
<p>Verified ledger payments for the accounts in this dashboard. Amounts are gross and exclude unreconciled or legacy-only records.</p>
<div id="billing-table"></div>
</section>
<section class="panel" aria-labelledby="trial-list-title">
<h2 id="trial-list-title">Customer accounts</h2>
<form class="controls" id="filters">
  <label>Search by email or workspace <input type="search" name="q" maxlength="160"></label>
  <label>Status <select name="status"><option value="all">All statuses</option><option value="active">Active</option><option value="expired">Trial expired</option><option value="paid">Paid access</option><option value="paid_ended">Paid access ended</option><option value="access_only">Payment unverified</option><option value="renewal_due">Paid access ends in 30 days</option></select></label>
  <label>Paid usage and payment window <select name="days"><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option></select></label>
  <button>Apply filters</button>
</form>
<p id="list-status" role="status"></p>
<div class="table-wrap" id="list"></div>
<div class="controls"><button id="prev" disabled>Previous</button><button id="next" disabled>Next</button></div>
</section>
<section class="panel" id="detail" aria-label="Account details" tabindex="-1" hidden></section>
</main>
<script nonce="${nonce}">
'use strict';
const $ = id => document.getElementById(id);
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function table(columns, records, empty) {
  if (!records.length) return element('p', empty);
  const wrap = element('div'); wrap.className = 'table-wrap';
  const grid = element('table');
  const head = grid.createTHead().insertRow();
  for (const column of columns) {
    const th = element('th', column); th.scope = 'col'; head.append(th);
  }
  const body = grid.createTBody();
  for (const record of records) {
    const row = body.insertRow();
    for (const value of record) row.insertCell().append(value ?? '—');
  }
  wrap.append(grid);
  return wrap;
}
function metric(label, value) {
  const box = element('div'); box.className = 'metric';
  box.append(element('dt', label), element('dd', value));
  return box;
}
const date = value => value ? new Date(value).toLocaleString() : '—';
const statusLabel = {active: 'Active trial', expired: 'Trial expired', paid: 'Paid access',
  paid_ended: 'Paid access ended', access_only: 'Payment unverified'};
function money(value, currency) {
  if (!Number.isSafeInteger(value) || !/^[A-Z]{3}$/.test(currency)) return '—';
  const formatter = new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'code' });
  return formatter.format(value / (10 ** formatter.resolvedOptions().maximumFractionDigits));
}
function appendActivity(panel, title, activity) {
  panel.append(element('h3', title));
  if (!activity) {
    panel.append(element('p', 'No telemetry available for this window.'));
    return;
  }
  panel.append(element('p', date(activity.start) + ' to ' + date(activity.end) + '. ' +
    activity.active_actors + ' distinct actors took a recorded product action. Last recorded product action: ' + date(activity.last_action) + '.'),
    table(['Feature action', 'Recorded actions', 'Distinct actors'], activity.features.map(row =>
      [row.label, row.actions, row.actors]), 'No recorded activities.'));
  if (!activity.collecting) panel.append(element('p', 'New analytics collection is currently unconfigured.'));
}
async function get(params, signal) {
  const response = await fetch('/api/admin/trials?' + params, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(response.status === 401 ? 'Session expired. Sign in again.' :
    response.status === 403 ? 'Platform owner access is required.' : 'Could not load customer data. Try again.');
  return response.json();
}
let page = 1;
let filters = new URLSearchParams();
let listRequest, detailRequest;
async function list() {
  listRequest?.abort();
  detailRequest?.abort();
  listRequest = new AbortController();
  const signal = listRequest.signal;
  $('detail').hidden = true;
  $('detail').replaceChildren();
  $('list').replaceChildren();
  $('list-status').textContent = 'Loading accounts…';
  $('prev').disabled = $('next').disabled = true;
  try {
    const params = new URLSearchParams(filters);
    params.set('page', page);
    const data = await get(params, signal);
    if (signal.aborted) return;
    const total = Object.values(data.totals).reduce((sum, count) => sum + count, 0);
    const { conversion, paidEngagement, provisioned, renewalsDue, pipeline, paymentsByCurrency } = data.overview;
    $('totals').replaceChildren(metric('Total accounts', total),
      metric('New accounts · ' + data.days + 'd', pipeline.new_accounts),
      metric('Active trials', data.totals.active), metric('Trials expired', data.totals.expired),
      metric('Trials ending in 3 days', pipeline.trials_ending), metric('Active trials with no recorded owner sign-in', pipeline.trials_without_sign_in),
      metric('Paid access', data.totals.paid), metric('Paid access ended', data.totals.paid_ended),
      metric('Payment unverified', data.totals.access_only),
      metric('Trial-to-paid conversion', conversion.decided ? Math.round(1000 * conversion.paid / conversion.decided) / 10 + '%' : '—'),
      metric('Provisioned users', provisioned), metric('Paid access ends in 30 days', renewalsDue),
      metric('Paid workspaces with activity · ' + data.days + 'd', paidEngagement?.workspaces ?? '—'),
      metric('Distinct paid workspace actors · ' + data.days + 'd', paidEngagement?.actors ?? '—'),
      metric('Paid accounts with no recorded activity · ' + data.days + 'd',
        paidEngagement ? data.totals.paid - paidEngagement.workspaces : '—'));
    $('billing-table').replaceChildren(table(['Currency', 'Payments', 'Gross all time', 'Gross last ' + data.days + ' days'],
      paymentsByCurrency.map(row => [row.currency, row.payments, money(row.total, row.currency), money(row.recent, row.currency)]),
      'No verified payment records.'));
    $('billing-table').append(element('p', 'Trial conversion: ' + conversion.paid + ' paid out of ' + conversion.decided +
      ' trials with a recorded outcome. Activity counts depend on available telemetry.'));
    const first = (page - 1) * data.pageSize + 1;
    const last = first + data.trials.length - 1;
    $('list-status').textContent = data.trials.length ? 'Showing ' + first + '–' + last + ' of ' + data.matched : 'No accounts on this page.';
    $('prev').disabled = page === 1;
    $('next').disabled = !data.trials.length || last >= data.matched;
    $('list').append(table(['Account email', 'Workspace', 'Status', 'Access deadline', 'Provisioned users', 'Last recorded action'],
      data.trials.map(trial => {
        const button = element('button', trial.email);
        button.className = 'link';
        button.addEventListener('click', () => detail(trial.email));
        return [button, trial.workspace_name || 'Awaiting workspace', statusLabel[trial.status],
          date(trial.paid_since == null ? (trial.status === 'access_only' ? null : trial.trial_ends_at) : trial.paid_until), trial.provisioned, date(trial.last_recorded_action)];
      }), 'Try another search or status.'));
  } catch (error) {
    if (!signal.aborted) $('list-status').textContent = error.message;
  }
}
async function detail(email) {
  detailRequest?.abort();
  detailRequest = new AbortController();
  const signal = detailRequest.signal;
  const panel = $('detail');
  panel.hidden = false;
  const loading = element('p', 'Loading account details…');
  loading.setAttribute('role', 'status');
  panel.replaceChildren(loading);
  panel.focus();
  try {
    const data = await get(new URLSearchParams({signup: email}), signal);
    if (signal.aborted) return;
    const { trial, inventory, members, invitations, activity, paidActivity, accessActivity, billing } = data;
    panel.replaceChildren(element('h2', trial.workspace_name || trial.email),
      element('p', statusLabel[trial.status] + ' · ' + trial.email + ' · Last owner sign-in: ' + date(trial.last_login_at)),
      element('p', 'Signed up: ' + date(trial.started_at) + ' · Trial window ended or ends: ' + date(data.trialEnd)),
      element('h3', 'Plan and payments'),
      element('p', (trial.plan || 'No recorded plan') + ' · Earliest payment on record: ' + date(trial.paid_since)
        + ' · Paid access deadline: ' + date(trial.paid_until)),
      table(['Evidence', 'Tier', 'Amount', 'Recorded', 'Paid access through'], billing.map(row => [
        trial.billing_source === 'ledger' ? 'Verified ledger' : 'Legacy billing record', row.tier,
        money(row.amount, row.currency), date(row.recorded_at), date(row.entitlement_until),
      ]), 'No payment record available.'),
      element('h3', 'Saved workspace data'),
      element('p', inventory ? 'Current saved records as of ' + date(data.savedAt) + '. Counts exclude flagged sample records. Contract evidence can come from a file or pasted text.' : 'No readable saved workspace snapshot.'));
    if (inventory) {
      const metrics = element('dl'); metrics.className = 'summary';
      for (const [label, value] of [
        ['Subscriptions', inventory.subscriptions], ['With contract terms', inventory.subscriptionsWithContractTerms],
        ['With source evidence', inventory.subscriptionsWithContractEvidence], ['With OCR evidence', inventory.subscriptionsWithOcr],
        ['Active with evidence missing', inventory.activeSubscriptionsMissingEvidence], ['Invoices', inventory.invoices],
        ['Directory entries', inventory.directoryEntries],
      ]) metrics.append(metric(label, value));
      panel.append(metrics);
    }
    if (data.trialEnd > trial.started_at) appendActivity(panel, 'Feature usage during trial', activity);
    if (trial.paid_since != null) appendActivity(panel, 'Feature usage after payment', paidActivity);
    if (trial.status === 'access_only') appendActivity(panel, 'Recent workspace feature usage', accessActivity);
    panel.append(element('p', 'Zero means no event was recorded. Page views, browser-only actions and exports are outside this report. Earlier activity may predate telemetry.'),
      element('h3', 'Users and roles'),
      element('p', members.filter(member => member.status === 'active').length + ' provisioned users. Login times and roles reflect current records.'),
      table(['User', 'Role', 'Membership', 'Added', 'Last sign-in'], members.map(member =>
        [member.email, member.role, member.status, date(member.created_at), date(member.last_login_at)]), 'No workspace memberships.'),
      element('h3', 'Invitations'),
      table(['Invitee', 'Proposed role', 'Status', 'Sent', 'Expires'], invitations.map(invite =>
        [invite.email, invite.role, invite.status, date(invite.created_at), date(invite.expires_at)]), 'No retained invitation records.'));
  } catch (error) {
    if (!signal.aborted) panel.replaceChildren(element('p', error.message));
  }
}
$('filters').addEventListener('submit', event => {
  event.preventDefault();
  filters = new URLSearchParams(new FormData(event.currentTarget));
  page = 1;
  list();
});
$('prev').addEventListener('click', () => { page--; list(); });
$('next').addEventListener('click', () => { page++; list(); });
list();
</script>
</body></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    },
  });
}
