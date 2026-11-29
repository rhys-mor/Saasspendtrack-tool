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
<title>Trial dashboard | SaaS Spend Track</title>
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
<h1>Trial dashboard</h1>
<p>Signups, workspace adoption, saved data and team access.</p>
<dl class="summary" id="totals"></dl>
<section class="panel" aria-labelledby="trial-list-title">
<h2 id="trial-list-title">Trial signups</h2>
<form class="controls" id="filters">
  <label>Search by email or workspace <input type="search" name="q" maxlength="160"></label>
  <label>Status <select name="status"><option value="all">All statuses</option><option value="active">Active</option><option value="expired">Expired</option><option value="converted">Paid or activated</option></select></label>
  <button>Apply filters</button>
</form>
<p id="list-status" role="status"></p>
<div class="table-wrap" id="list"></div>
<div class="controls"><button id="prev" disabled>Previous</button><button id="next" disabled>Next</button></div>
</section>
<section class="panel" id="detail" aria-label="Trial details" tabindex="-1" hidden></section>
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
const statusLabel = {active: 'Active trial', expired: 'Expired', converted: 'Paid or activated'};
async function get(params, signal) {
  const response = await fetch('/api/admin/trials?' + params, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(response.status === 401 ? 'Session expired. Sign in again.' :
    response.status === 403 ? 'Platform owner access is required.' : 'Could not load trial data. Try again.');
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
  $('list-status').textContent = 'Loading trials…';
  $('prev').disabled = $('next').disabled = true;
  try {
    const params = new URLSearchParams(filters);
    params.set('page', page);
    const data = await get(params, signal);
    if (signal.aborted) return;
    const total = Object.values(data.totals).reduce((sum, count) => sum + count, 0);
    $('totals').replaceChildren(metric('Total signups', total),
      metric('Active trials', data.totals.active), metric('Expired', data.totals.expired),
      metric('Paid or activated', data.totals.converted));
    const first = (page - 1) * data.pageSize + 1;
    const last = first + data.trials.length - 1;
    $('list-status').textContent = data.trials.length ? 'Showing ' + first + '–' + last + ' of ' + data.matched : 'No trials on this page.';
    $('prev').disabled = page === 1;
    $('next').disabled = !data.trials.length || last >= data.matched;
    $('list').append(table(['Signup email', 'Workspace', 'Status', 'Started', 'Trial ends', 'Provisioned users', 'Last recorded trial action'],
      data.trials.map(trial => {
        const button = element('button', trial.email);
        button.className = 'link';
        button.addEventListener('click', () => detail(trial.email));
        return [button, trial.workspace_name || 'Awaiting workspace', statusLabel[trial.status],
          date(trial.started_at), date(trial.trial_ends_at), trial.provisioned, date(trial.last_recorded_trial_action)];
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
  const loading = element('p', 'Loading trial details…');
  loading.setAttribute('role', 'status');
  panel.replaceChildren(loading);
  panel.focus();
  try {
    const data = await get(new URLSearchParams({signup: email}), signal);
    if (signal.aborted) return;
    const { trial, inventory, members, invitations, activity } = data;
    panel.replaceChildren(element('h2', trial.workspace_name || trial.email),
      element('p', statusLabel[trial.status] + ' · ' + trial.email + ' · Signup last sign-in: ' + date(trial.last_login_at)),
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
    panel.append(element('h3', 'Feature usage during trial'));
    if (activity) {
      panel.append(element('p', date(trial.started_at) + ' to ' + date(data.trialEnd) + '. ' +
        activity.active_actors + ' distinct actors took a recorded product action. Last recorded product action: ' + date(activity.last_action) + '.'),
        table(['Feature action', 'Recorded actions', 'Distinct actors'], activity.features.map(row =>
          [row.label, row.actions, row.actors]), 'No recorded activities.'));
      if (!activity.collecting) panel.append(element('p', 'New analytics collection is currently unconfigured.'));
    } else panel.append(element('p', 'Trial activity telemetry is unavailable for this signup.'));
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
