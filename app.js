// SaaS Spend Track - vanilla JS app with localStorage persistence.

const STORAGE_KEY = 'saasspendtrack.v1'; // Legacy data: read-only until explicit import.
const UNSYNCED_DRAFT_KEY = 'saasspendtrack.unsynced-draft.v1'; // Old global recovery key: preserve read-only.
const WORKSPACE_DRAFT_PREFIX = 'saasspendtrack.workspace-draft.v2.'; // Scoped to authenticated workspace.
const CYCLE_MONTHS = Object.freeze({ weekly: 12/52, monthly: 1, quarterly: 3, yearly: 12 });
const AVATAR_COLORS = ['#6941c6', '#087f73', '#a94312', '#175cd3', '#c01048', '#854a0e', '#6938b9', '#026aa2'];

let state = { subscriptions: [] };
let uiSort = { key: 'renewal', dir: 'asc' };

// -------- storage --------
function ensureStateShape() {
  if (!Array.isArray(state.subscriptions)) state.subscriptions = [];
  if (!Array.isArray(state.invoices)) state.invoices = [];
  if (!Array.isArray(state.employees)) state.employees = [];
  if (!state.alertLog || typeof state.alertLog !== 'object') state.alertLog = {};
  if (!state.settings || typeof state.settings !== 'object') state.settings = {};
  if (!state.settings.autoSentAlerts || typeof state.settings.autoSentAlerts !== 'object') state.settings.autoSentAlerts = {};
  if (!state.settings.plan) state.settings.plan = 'free';
  if (!state.settings.billingCycle) state.settings.billingCycle = 'annual';
}
// Legacy browser data is retained as an import candidate, never displayed as
// authenticated workspace data. A signed-in account must hydrate from D1.
let _legacyBrowserData = null;
function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        _legacyBrowserData = parsed;
      }
    }
  } catch (_) {}
  state = { subscriptions: [] };
  ensureStateShape();
}

const PLANS = {
  free:       { label: 'Free',       subLimit: 10 },
  pro:        { label: 'Pro',        subLimit: Infinity },
  enterprise: { label: 'Enterprise', subLimit: Infinity },
};
function currentPlan() { return PLANS[state.settings.plan] ? state.settings.plan : 'free'; }
function setPlan(p) {
  if (!PLANS[p]) return;
  state.settings.plan = p;
  save();
  renderPlanBadge();
  renderPricing();
  renderAll();
}
function renderPlanBadge() { /* plan tiers removed; see Plans view */ }
function renderPricing() { return; /* pricing is static now */
  const p = currentPlan();
  document.querySelectorAll('.pricing-card').forEach(card => {
    const isCurrent = card.dataset.plan === p;
    card.classList.toggle('plan-active', isCurrent);
    // Remove any prior tag before re-adding
    card.querySelectorAll('.current-plan-tag').forEach(t => t.remove());
    if (isCurrent) {
      const tag = document.createElement('div');
      tag.className = 'current-plan-tag';
      tag.textContent = 'Current plan';
      card.appendChild(tag);
    }
  });
  applyBillingCycle(state.settings.billingCycle || 'annual');
}

function applyBillingCycle(cycle) {
  document.querySelectorAll('.bt-opt').forEach(b => {
    const on = b.dataset.bill === cycle;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('[data-price-monthly]').forEach(el => {
    el.textContent = cycle === 'annual' ? el.dataset.priceAnnual : el.dataset.priceMonthly;
  });
  document.querySelectorAll('[data-suffix-monthly]').forEach(el => {
    el.textContent = cycle === 'annual' ? el.dataset.suffixAnnual : el.dataset.suffixMonthly;
  });
  document.querySelectorAll('[data-cycle-monthly]').forEach(el => {
    el.textContent = cycle === 'annual' ? el.dataset.cycleAnnual : el.dataset.cycleMonthly;
  });
  state.settings.billingCycle = cycle;
  save();
}

function invoiceStatus(inv) {
  if (inv.paidDate) return 'paid';
  const today = new Date(); today.setHours(0,0,0,0);
  const due = parseDate(inv.dueDate);
  if (due && due < today) return 'overdue';
  return 'pending';
}
function subName(id) { return state.subscriptions.find(s => s.id === id)?.name || '-'; }
function subTeam(id) { return state.subscriptions.find(s => s.id === id)?.team || ''; }
// Storage: localStorage is the instant local cache; the server (D1, keyed to the
// signed-in account) is the source of truth so data follows the user across
// devices. save() writes the cache immediately and debounces a push to the server.
// The browser cache is not proof of workspace ownership. Do not PUT anything
// until the authenticated server has resolved the current workspace.
let _serverHydrated = false;
let _serverVersion = null;
let _serverSaveBlocked = false;
let _serverSaveInFlight = false;
let _localEditCounter = 0;
let _legacyImportPending = false;
let _legacyImportDirty = false;
let _workspaceDraftKey = null;
let _draftRecoveryPending = false;
function showDraftRecoveryBanner() {
  if (!_workspaceDraftKey || document.getElementById('workspace-draft-recovery')) return;
  const banner = document.createElement('section');
  banner.id = 'workspace-draft-recovery';
  banner.setAttribute('role', 'alert');
  banner.style.cssText = 'padding:14px;margin:12px;border:1px solid #eab308;border-radius:8px;';
  const description = document.createElement('p');
  description.textContent = 'Unsynced workspace changes were found on this browser. Automatic saving is paused. Export the recovery draft, compare it with the server workspace, then explicitly discard the draft to resume editing.';
  const exportButton = document.createElement('button');
  exportButton.type = 'button';
  exportButton.textContent = 'Export recovery draft';
  exportButton.addEventListener('click', () => {
    const raw = localStorage.getItem(_workspaceDraftKey);
    if (!raw) return alert('Recovery draft is no longer available.');
    const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'saasspendtrack-workspace-recovery.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  const discardButton = document.createElement('button');
  discardButton.type = 'button';
  discardButton.textContent = 'Discard draft and resume';
  discardButton.style.marginLeft = '12px';
  discardButton.addEventListener('click', () => {
    if (!confirm('Discard the unsynced recovery draft for this workspace? Export and review it first. This cannot be undone.')) return;
    try { localStorage.removeItem(_workspaceDraftKey); }
    catch (_) { return alert('Could not remove the recovery draft. Saving remains paused.'); }
    _draftRecoveryPending = false;
    _serverSaveBlocked = false;
    banner.remove();
    toast('Recovery draft discarded. Server workspace remains unchanged.', 'info');
    if (_legacyImportPending && _serverHydrated && _serverVersion === 0) showLegacyImportPrompt();
  });
  banner.append(description, exportButton, discardButton);
  (document.querySelector('main') || document.body).prepend(banner);
}
function setAuthenticatedWorkspace(workspaceId) {
  if (typeof workspaceId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(workspaceId)) {
    _serverSaveBlocked = true;
    toast('Cannot verify workspace identity. Saving is paused.', 'error');
    return false;
  }
  _workspaceDraftKey = WORKSPACE_DRAFT_PREFIX + workspaceId;
  try { _draftRecoveryPending = !!localStorage.getItem(_workspaceDraftKey); }
  catch (_) { _draftRecoveryPending = true; }
  if (_draftRecoveryPending) {
    _serverSaveBlocked = true;
    toast('An unsynced draft exists for this workspace. It was not overwritten or uploaded. Export it before continuing.', 'error');
    showDraftRecoveryBanner();
  }
  return true;
}
function save() {
  _localEditCounter++;
  if (_legacyImportPending) _legacyImportDirty = true;
  // Never overwrite the legacy cache. It may belong to another account or
  // contain unreviewed currencies. Keep an isolated recovery draft instead.
  // Drafts are never auto-displayed or uploaded to a newly signed-in workspace.
  // Never overwrite a pre-existing recovery draft or create a global draft
  // before the server has identified this account's workspace.
  if (_serverHydrated && _workspaceDraftKey && !_draftRecoveryPending && !_legacyImportPending) {
    try { localStorage.setItem(_workspaceDraftKey, JSON.stringify({
      savedAt: new Date().toISOString(), data: state, serverVersion: _serverVersion,
      workspaceId: _workspaceDraftKey.slice(WORKSPACE_DRAFT_PREFIX.length),
    })); } catch (_) {}
  }
  if (_serverHydrated && !_serverSaveBlocked && !_legacyImportPending && !_draftRecoveryPending) scheduleServerSave();
}

let _serverSaveTimer = null;
function scheduleServerSave() {
  if (_serverSaveTimer) clearTimeout(_serverSaveTimer);
  _serverSaveTimer = setTimeout(pushServerSave, 1200);
}
async function pushServerSave() {
  if (!_serverHydrated || _serverSaveBlocked || _legacyImportPending || _draftRecoveryPending) return;
  if (_serverSaveInFlight) return; // The active save will flush newer local changes.
  _serverSaveInFlight = true;
  const snapshot = JSON.stringify(state);
  const editRevision = _localEditCounter;
  try {
    const response = await fetch('/api/data', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'If-Match': String(_serverVersion) },
      body: snapshot,
    });
    if (response.status === 409 || response.status === 428) {
      _serverSaveBlocked = true;
      toast('Another person updated this workspace. Your local changes are preserved; reload to reconcile before saving.', 'error');
      return;
    }
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      if (['invalid_currency', 'currency_locked', 'currency_review_required'].includes(problem?.error)) {
        toast(problem.message + ' Your browser copy is preserved.', 'error');
        return;
      }
      console.warn('Workspace save was not accepted:', response.status);
      toast('Workspace changes could not be saved. Your browser copy is preserved.', 'error');
      return;
    }
    const saved = await response.json();
    if (!Number.isSafeInteger(saved.version) || saved.version <= _serverVersion) {
      _serverSaveBlocked = true;
      toast('Could not verify the saved workspace revision. Saving paused to protect your data.', 'error');
      return;
    }
    _serverVersion = saved.version;
    if (editRevision === _localEditCounter) {
      try { if (_workspaceDraftKey) localStorage.removeItem(_workspaceDraftKey); } catch (_) {}
    } else scheduleServerSave();
  } catch (_) {
    toast('Workspace changes are not synced. Your browser copy is preserved.', 'error');
  } finally {
    _serverSaveInFlight = false;
  }
}

// Explicit one-time migration for records stored by older browser-only builds.
// The original legacy key remains untouched even after a successful import.
async function offerLegacyImport() {
  if (!_legacyBrowserData || _serverVersion !== 0 || !_serverHydrated || !_legacyImportPending || _draftRecoveryPending || _serverSaveBlocked) return;
  if (_legacyImportDirty) {
    alert('Changes were made while reviewing the legacy import. Import is paused to prevent replacing those edits. Reload and review the import before editing.');
    return;
  }
  const legacy = _legacyBrowserData;
  const subscriptions = Array.isArray(legacy.subscriptions) ? legacy.subscriptions : [];
  const invoices = Array.isArray(legacy.invoices) ? legacy.invoices : [];
  const employees = Array.isArray(legacy.employees) ? legacy.employees : [];
  const count = subscriptions.length + invoices.length + employees.length;
  if (!count) return;
  const currency = prompt(
    'Import ' + subscriptions.length + ' subscriptions, ' + invoices.length +
    ' invoices and ' + employees.length + ' employees from this browser?\\n\\n' +
    'These records have NOT been verified as belonging to this workspace. ' +
    'Check their ownership and original currency before continuing.\\n\\n' +
    'Enter the original 3-letter currency code (for example USD, INR, EUR). ' +
    'Amounts will NOT be converted. Cancel to leave everything untouched.'
  );
  if (currency === null) return;
  const code = currency.trim().toUpperCase();
  try {
    if (!/^[A-Z]{3}$/.test(code) || (typeof Intl.supportedValuesOf === 'function' && !Intl.supportedValuesOf('currency').includes(code))) throw new Error('invalid');
    new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
  } catch (_) {
    alert('Import cancelled: enter a valid ISO three-letter currency code.');
    return;
  }
  const existingCurrencies = new Set([...subscriptions, ...invoices]
    .map(item => typeof item.currency === 'string' ? item.currency.toUpperCase() : null)
    .filter(Boolean));
  if (existingCurrencies.size && (existingCurrencies.size !== 1 || !existingCurrencies.has(code))) {
    alert('Import cancelled: existing currency labels differ from your selection. Review and export your browser records before importing.');
    return;
  }
  if (!confirm('Confirm import into THIS signed-in workspace?\\n\\n' +
    subscriptions.length + ' subscriptions; ' + invoices.length + ' invoices; ' +
    employees.length + ' employees.\\n\\n' +
    'I confirm that ALL monetary records originally use ' + code +
    ', including records without currency labels. If any currency is unknown or mixed, cancel.\\n\\n' +
    'Amounts will not be converted. The original browser data will be retained. Import cannot be automatically undone.')) return;
  const imported = JSON.parse(JSON.stringify(legacy));
  if (!imported.settings || typeof imported.settings !== 'object') imported.settings = {};
  imported.settings.currency = code;
  imported.settings.display = { ...imported.settings.display, currency: code };
  // Preserve original amounts; label previously unlabeled records with the reviewed currency.
  for (const item of [...(imported.subscriptions || []), ...(imported.invoices || [])]) {
    if (!item.currency) item.currency = code;
  }
  imported.settings.legacyImportCurrencyReviewed = true;
  imported.settings.legacyImportAt = new Date().toISOString();
  const res = await fetch('/api/data', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'If-Match': '0' },
    body: JSON.stringify(imported),
  }).catch(() => null);
  if (!res || !res.ok) {
    alert('Import was not completed. The workspace may have changed or the connection failed. Reload to check before retrying.');
    _serverSaveBlocked = true;
    return;
  }
  const result = await res.json();
  if (!Number.isSafeInteger(result.version) || result.version < 1) {
    _serverSaveBlocked = true;
    alert('Import response could not be verified. Reload before making changes.');
    return;
  }
  _serverVersion = result.version;
  _legacyImportPending = false;
  _legacyImportDirty = false;
  document.getElementById('legacy-import-banner')?.remove();
  state = imported;
  ensureStateShape();
  renderAll();
  toast('Legacy records imported with original ' + code + ' amounts. The browser backup was preserved.', 'info');
}
function showLegacyImportPrompt() {
  if (_draftRecoveryPending || _serverSaveBlocked || document.getElementById('legacy-import-banner')) return;
  const banner = document.createElement('div');
  banner.id = 'legacy-import-banner';
  banner.setAttribute('role', 'status');
  banner.style.cssText = 'padding:14px;margin:12px;border:1px solid #eab308;border-radius:8px;';
  const message = document.createElement('span');
  message.textContent = 'Older records were found in this browser. They have not been added to your workspace. Review ownership and currency before importing. ';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Review legacy import';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await offerLegacyImport(); } finally { button.disabled = false; }
  });
  const startFresh = document.createElement('button');
  startFresh.type = 'button';
  startFresh.textContent = 'Start with empty workspace';
  startFresh.style.marginLeft = '12px';
  startFresh.addEventListener('click', () => {
    if (_draftRecoveryPending || _serverSaveBlocked || !_legacyImportPending) return;
    if (!confirm('Start with an empty workspace? Older browser records will stay in this browser and will NOT be imported.')) return;
    _legacyImportPending = false;
    _legacyImportDirty = false;
    _serverSaveBlocked = false;
    banner.remove();
    // Never upload a pre-review draft into the fresh workspace.
    state = { subscriptions: [] };
    ensureStateShape();
    _localEditCounter++;
    // Recovery drafts may only be removed by the dedicated recovery action.
    renderAll();
  });
  banner.append(message, button, startFresh);
  (document.querySelector('main') || document.body).prepend(banner);
}

function hasReviewAmount(value) {
  return (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
    Number.isFinite(Number(value));
}

function showCurrencyReview(snapshot, review) {
  if (document.getElementById('currency-review')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'currency-review';
  dialog.setAttribute('aria-labelledby', 'currency-review-title');
  dialog.addEventListener('cancel', event => event.preventDefault());

  const title = document.createElement('h2');
  title.id = 'currency-review-title';
  title.textContent = 'Review workspace currencies';

  const description = document.createElement('p');
  description.textContent = 'The workspace dashboard and editing are paused during currency review. The totals below use saved currency labels. Export the subscriptions and invoices to check the labels against the source documents.';

  const supported = new Set(Intl.supportedValuesOf?.('currency') || []);
  const currencies = new Map();
  function currencyGroup(record) {
    const label = record.currency == null || record.currency === ''
      ? 'Unlabeled'
      : typeof record.currency === 'string' ? record.currency.toUpperCase() : 'Invalid label';
    if (!currencies.has(label)) {
      currencies.set(label, { count: 0, monthly: 0, invoiced: 0, excluded: 0 });
    }
    const group = currencies.get(label);
    group.count++;
    return supported.has(label) ? group : null;
  }
  for (const subscription of snapshot.subscriptions || []) {
    const group = currencyGroup(subscription);
    if (!group || subscription.active === false) continue;
    const amount = subscription.cost;
    if (!Object.hasOwn(CYCLE_MONTHS, subscription.cycle) || !hasReviewAmount(amount)) {
      group.excluded++;
      continue;
    }
    group.monthly += monthlyCostInOriginalCurrency(subscription);
  }
  for (const invoice of snapshot.invoices || []) {
    const group = currencyGroup(invoice);
    if (!group) continue;
    if (hasReviewAmount(invoice.amount)) group.invoiced += Number(invoice.amount);
    else group.excluded++;
  }
  const summary = document.createElement('p');
  const savedCurrency = snapshot.settings?.currency ?? 'USD (default)';
  summary.textContent = 'Workspace currency: ' + String(savedCurrency);
  const breakdown = document.createElement('ul');
  for (const [label, group] of currencies) {
    const item = document.createElement('li');
    const { count, monthly, invoiced, excluded } = group;
    item.textContent = label + ': ' + count.toLocaleString() + (count === 1 ? ' record' : ' records');
    if (supported.has(label)) {
      const formatter = new Intl.NumberFormat('en-US', {
        style: 'currency', currency: label, currencyDisplay: 'code',
      });
      item.textContent += ' · Active monthly spend ' + formatter.format(monthly) +
        ' · Total recorded invoices ' + formatter.format(invoiced);
      if (excluded) item.textContent += ' · ' + excluded + ' excluded (invalid amount or billing frequency)';
    } else {
      item.textContent += ' · Excluded from totals';
    }
    breakdown.append(item);
  }
  breakdown.hidden = !currencies.size;

  const exportButton = document.createElement('button');
  exportButton.type = 'button';
  exportButton.className = 'btn';
  exportButton.textContent = 'Export records for review';
  exportButton.onclick = () => downloadFile('workspace-currency-review.json', JSON.stringify({
    workspaceCurrency: snapshot.settings?.currency ?? null,
    subscriptions: snapshot.subscriptions || [],
    invoices: snapshot.invoices || [],
  }, null, 2), 'application/json');

  dialog.append(title, description, summary, breakdown, exportButton);
  if (review?.canCorrectCurrency) {
    const form = document.createElement('form');
    const label = document.createElement('label');
    label.textContent = 'Verified original currency (ISO code)';
    const currency = document.createElement('input');
    currency.type = 'text';
    currency.required = true;
    currency.pattern = '[A-Za-z]{3}';
    currency.maxLength = 3;
    currency.autocomplete = 'off';
    label.append(currency);

    const confirmation = document.createElement('label');
    const verified = document.createElement('input');
    verified.type = 'checkbox';
    verified.required = true;
    confirmation.append(verified, ' I checked the source documents and confirmed that every saved subscription and invoice uses this currency.');
    const submit = document.createElement('button');
    submit.className = 'btn';
    submit.type = 'submit';
    submit.textContent = 'Correct currency labels';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');

    form.append(label, document.createElement('br'), confirmation, document.createElement('br'), submit, status);
    form.onsubmit = async event => {
      event.preventDefault();
      if (!verified.checked || submit.disabled) return;
      submit.disabled = true;
      status.textContent = 'Saving verified currency labels…';
      const response = await fetch('/api/data', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'If-Match': String(review.version),
          'X-Workspace-Action': 'correct-currency',
        },
        body: JSON.stringify({
          workspaceId: review.workspaceId,
          currency: currency.value.toUpperCase(),
          confirmed: true,
        }),
      }).catch(() => null);
      if (response?.ok) {
        location.reload();
      } else if (response?.status === 409) {
        status.textContent = 'The saved workspace changed. Reload and review the latest records before trying again.';
      } else {
        status.textContent = response?.status === 400
          ? 'Enter a supported three-letter currency code and confirm the currency of every record.'
          : 'Currency labels could not be saved. Check your connection and workspace access, then try again.';
        submit.disabled = false;
      }
    };
    dialog.append(form);
  } else {
    const owner = document.createElement('p');
    owner.textContent = 'Ask the workspace owner to review the original currency labels.';
    dialog.append(owner);
  }
  document.body.append(dialog);
  dialog.showModal();
}

// Pull the authoritative copy from the server. Never seed a workspace from
// unverified local browser data; legacy imports require explicit review.
async function syncFromServer() {
  const editsAtStart = _localEditCounter;
  let res;
  try {
    res = await fetch('/api/data', { headers: { accept: 'application/json' } });
  } catch (_) { return; }            // offline: stay on cache
  if (!res.ok) return;               // 401 (not signed in): gate covers the UI
  let j;
  try { j = await res.json(); } catch (_) { return; }
  if (j && j.data) {
    if (editsAtStart !== _localEditCounter) {
      toast('Local changes occurred while loading the workspace. Refresh before continuing to avoid overwriting them.', 'error');
      return; // Block writes rather than overwrite either copy.
    }
    if (!Number.isSafeInteger(j.version) || j.version < 1) {
      toast('Workspace revision unavailable. Saving is paused to protect your records.', 'error');
      return;
    }
    if (!setAuthenticatedWorkspace(j.workspaceId)) return;
    if (j.needsCurrencyReview) {
      _serverSaveBlocked = true;
      showCurrencyReview(j.data, j);
      return;
    }
    _serverVersion = j.version;
    _serverHydrated = true;
    state = j.data;
    ensureStateShape();
    try { renderPlanBadge(); } catch (_) {}
    try { renderPricing(); } catch (_) {}
    renderAll();
    try { switchView(viewFromHash(), { replaceHistory: true }); } catch (_) {}
  } else if (j && j.empty) {
    if (!setAuthenticatedWorkspace(j.workspaceId)) return;
    // Never silently treat local browser records as this workspace's records.
    // Legacy amounts may be INR, USD or other currencies; importing requires
    // an explicit currency review and user confirmation in a later workflow.
    const legacyData = (_legacyBrowserData?.subscriptions?.length) ||
      (_legacyBrowserData?.invoices?.length) ||
      (_legacyBrowserData?.employees?.length);
    if (legacyData) {
      _legacyImportPending = true;
      _legacyImportDirty = editsAtStart !== _localEditCounter;
      // Keep the original browser cache intact for a deliberate, currency-reviewed
      // import. Never show those records as belonging to this empty workspace.
      renderAll();
      _serverVersion = 0;
      _serverHydrated = true;
      showLegacyImportPrompt();
      toast('Older browser records found. Review ownership and currency before importing.', 'info');
      return; // No uploads unless the user explicitly confirms migration.
    }
    // Even an empty browser cache may contain preferences from another account.
    // Begin with a fresh workspace state, not those cached settings.
    state = { subscriptions: [] };
    ensureStateShape();
    renderAll();
    _serverVersion = 0;
    _serverHydrated = true;
    if (editsAtStart !== _localEditCounter) {
      toast('Changes made during workspace loading were not uploaded. Refresh before editing.', 'error');
      _serverSaveBlocked = true;
    }
  }
}

// -------- math --------
function monthlyCost(sub) {
  return monthlyCostInOriginalCurrency(sub);
}
function monthlyCostInOriginalCurrency(sub) {
  const months = Object.hasOwn(CYCLE_MONTHS, sub.cycle) ? CYCLE_MONTHS[sub.cycle] : null;
  return months ? periodCost(sub) / months : 0;
}
function periodCost(sub) { const amount = Number(sub.cost); return Number.isFinite(amount) ? amount : 0; } // cost for one billing period as stored

// Consumption: returns { total, assigned, utilized, unused, utilizationPct, unusedCostMonthly } or null
function consumption(sub) {
  const total = Number(sub.licenses);
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  const seats = value => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(total, Math.max(0, Math.floor(n))) : 0;
  };
  const assigned = seats(sub.assigned);
  const utilized = seats(sub.utilized);
  const unused = total - utilized;
  const utilizationPct = Math.round((utilized / total) * 100);
  const unusedCostMonthly = sub.active === false ? 0 : (unused / total) * Math.max(0, monthlyCost(sub));
  return { total, assigned, utilized, unused, utilizationPct, unusedCostMonthly };
}
function workspaceCurrency() {
  const code = state.settings?.currency || 'USD';
  try { new Intl.NumberFormat('en-US', { style: 'currency', currency: code }); return code; }
  catch (_) { return 'USD'; }
}
function formatMoney(n) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: workspaceCurrency(),
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(Number(n) || 0);
}
function formatMoneyShort(n) {
  const code = workspaceCurrency();
  const prefix = code === 'USD' ? String.fromCharCode(36) : code + ' ';
  if (n >= 1000) return prefix + (n / 1000).toFixed(1) + 'k';
  return prefix + Number(n || 0).toFixed(0);
}
function parseDate(s) { return s ? new Date(s + 'T00:00:00') : null; }
function daysUntil(dateStr) {
  const d = parseDate(dateStr);
  if (!d) return null;
  const now = new Date(); now.setHours(0,0,0,0);
  return Math.round((d - now) / 86400000);
}
function addCycles(date, cycle, n) {
  const d = new Date(date);
  if (cycle === 'weekly') { d.setDate(d.getDate() + 7 * n); return d; }
  const months = { monthly: 1, quarterly: 3, yearly: 12 }[cycle];
  if (!months) return null;
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months * n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return d;
}
function nextRenewal(sub) {
  const stored = parseDate(sub.renewal);
  if (!stored || !Number.isFinite(stored.getTime())) return null;
  const today = new Date(); today.setHours(0,0,0,0);
  if (stored >= today) return stored;
  const cycle = sub.cycle || 'monthly';
  const months = { monthly: 1, quarterly: 3, yearly: 12 }[cycle];
  if (cycle !== 'weekly' && !months) return null;
  const elapsedMonths = (today.getFullYear() - stored.getFullYear()) * 12 + today.getMonth() - stored.getMonth();
  let n = cycle === 'weekly' ? Math.max(0, Math.floor((today - stored) / 604800000) - 1) : Math.max(0, Math.floor(elapsedMonths / months));
  let d = addCycles(stored, cycle, n);
  while (d < today) d = addCycles(stored, cycle, ++n);
  return d;
}
function localDateISO(d) {
  return d && Number.isFinite(d.getTime()) ? [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-') : null;
}
function nextRenewalISO(sub) {
  return localDateISO(nextRenewal(sub));
}
function formatDate(dateStr) {
  const d = parseDate(dateStr);
  if (!d) return '-';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
// -------- interactivity: toast + animated numbers --------
function toast(message, kind) {
  const container = document.getElementById('toast-container');
  if (!container) { console.log('[toast]', message); return; }
  const el = document.createElement('div');
  el.className = `toast ${kind || 'info'}`;
  el.textContent = message;
  container.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 240);
  }, 3200);
}

// Smoothly animate a number from its current displayed value to `target`.
// The el's `data-num` attribute stores the last raw number.
function animateNumber(el, target, formatter) {
  if (!el) return;
  const start = Number(el.dataset.num) || 0;
  const end = Number(target) || 0;
  el.dataset.num = String(end);
  if (start === end) { el.textContent = formatter(end); return; }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = formatter(end);
    return;
  }
  const duration = 700;
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / duration);
    // ease-out cubic
    const eased = 1 - Math.pow(1 - p, 3);
    const v = start + (end - start) * eased;
    el.textContent = formatter(v);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const fmtMoney = (n) => formatMoney(n);
const fmtInt = (n) => String(Math.round(n));

function avatarColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
function initials(name) {
  return name.trim().split(/\s+/).map(w => w[0]).slice(0,2).join('').toUpperCase();
}

// -------- rendering --------
function activeSubs() { return state.subscriptions.filter(s => s.active !== false); }

function renderDashboard() {
  const active = activeSubs();
  const totalMonthly = active.reduce((sum, s) => sum + monthlyCost(s), 0);
  const totalAnnual = totalMonthly * 12;
  const paused = state.subscriptions.length - active.length;

  animateNumber(document.getElementById('stat-monthly'), totalMonthly, fmtMoney);
  document.getElementById('stat-monthly-sub').textContent = `${active.length} active · ${paused} paused`;
  animateNumber(document.getElementById('stat-annual'), totalAnnual, fmtMoney);

  // Invoices YTD paid / pending
  const yearStart = new Date(new Date().getFullYear(), 0, 1);
  const today = new Date(); today.setHours(23, 59, 59, 999);
  const paidYtd = state.invoices.filter(i => i.paidDate && parseDate(i.paidDate) >= yearStart && parseDate(i.paidDate) <= today);
  const paidTotal = paidYtd.reduce((s, i) => s + (Number.isFinite(Number(i.amount)) ? Number(i.amount) : 0), 0);
  const pending = state.invoices.filter(i => invoiceStatus(i) !== 'paid');
  const overdue = pending.filter(i => invoiceStatus(i) === 'overdue');
  const pendingTotal = pending.reduce((s, i) => s + (Number.isFinite(Number(i.amount)) ? Number(i.amount) : 0), 0);
  animateNumber(document.getElementById('stat-paid'), paidTotal, fmtMoney);
  document.getElementById('stat-paid-sub').textContent = `${paidYtd.length} invoice${paidYtd.length === 1 ? '' : 's'}`;
  animateNumber(document.getElementById('stat-pending'), pendingTotal, fmtMoney);
  const pendEl = document.getElementById('stat-pending-sub');
  pendEl.textContent = `${pending.length} pending · ${overdue.length} overdue`;
  document.getElementById('stat-pending').style.color = overdue.length ? 'var(--danger)' : '';

  const withDates = active.filter(s => s.renewal).map(s => ({ s, next: nextRenewalISO(s) })).sort((a,b) => parseDate(a.next) - parseDate(b.next));

  // Category chart
  const byCat = {};
  active.forEach(s => {
    const c = s.category || 'Uncategorized';
    byCat[c] = (byCat[c] || 0) + monthlyCost(s);
  });
  const catEntries = Object.entries(byCat).sort((a,b) => b[1] - a[1]);
  const max = catEntries[0]?.[1] || 1;
  const chart = document.getElementById('category-chart');
  chart.innerHTML = catEntries.length ? catEntries.map(([cat, val]) => `
    <div class="chart-row">
      <span>${escapeHtml(cat)}</span>
      <div class="chart-bar"><div class="chart-bar-fill" style="--w:${(val/max*100).toFixed(1)}%"></div></div>
      <span class="chart-value">${formatMoney(val)}/mo</span>
    </div>
  `).join('') : '<p class="empty" style="padding:20px 0">Add subscriptions to see the breakdown.</p>';

  // Team chart
  const byTeam = {};
  active.forEach(s => {
    const t = s.team || 'Unassigned';
    byTeam[t] = (byTeam[t] || 0) + monthlyCost(s);
  });
  const teamEntries = Object.entries(byTeam).sort((a,b) => b[1] - a[1]);
  const teamMax = teamEntries[0]?.[1] || 1;
  const teamChart = document.getElementById('team-chart');
  teamChart.innerHTML = teamEntries.length ? teamEntries.map(([t, v]) => `
    <div class="chart-row">
      <span>${escapeHtml(t)}</span>
      <div class="chart-bar"><div class="chart-bar-fill" style="--w:${(v/teamMax*100).toFixed(1)}%"></div></div>
      <span class="chart-value">${formatMoney(v)}/mo</span>
    </div>
  `).join('') : '<p class="empty" style="padding:20px 0">Assign a team on each subscription to see the breakdown.</p>';

  // Vendor totals
  renderVendorTotals();

  // Invoices due soon
  const dueSoon = state.invoices
    .filter(i => invoiceStatus(i) !== 'paid')
    .sort((a,b) => (parseDate(a.dueDate) || 0) - (parseDate(b.dueDate) || 0))
    .slice(0, 6);
  const dueEl = document.getElementById('due-list');
  dueEl.innerHTML = dueSoon.length ? dueSoon.map(i => {
    const st = invoiceStatus(i);
    const d = daysUntil(i.dueDate);
    const cls = st === 'overdue' ? 'danger' : d <= 7 ? 'warn' : 'ok';
    const dayLabel = d < 0 ? `${Math.abs(d)}d overdue` : d === 0 ? 'today' : `${d}d`;
    return `<li>
      <div><div class="name">${escapeHtml(subName(i.subId))}</div><div class="meta">${escapeHtml(i.invoiceNumber || 'no #')} · due ${formatDate(i.dueDate)}</div></div>
      <div style="display:flex;align-items:center;gap:10px">
        <span class="amount">${formatMoney(i.amount)}</span>
        <span class="badge ${cls}">${dayLabel}</span>
      </div>
    </li>`;
  }).join('') : '<p class="empty" style="padding:20px 0">Nothing due.</p>';

  // Upcoming renewals - projected forward for stale dates
  const upcoming = withDates.filter(x => { const d = daysUntil(x.next); return d !== null && d >= 0 && d <= 30; }).slice(0, 6);
  const ul = document.getElementById('upcoming-list');
  ul.innerHTML = upcoming.length ? upcoming.map(({ s, next }) => {
    const d = daysUntil(next);
    const badge = d <= 3 ? 'danger' : d <= 7 ? 'warn' : 'ok';
    const projected = next !== s.renewal;
    return `<li>
      <div><div class="name">${escapeHtml(s.name)}</div><div class="meta">${formatDate(next)}${projected ? ' <span class="badge" style="font-size:10px">projected</span>' : ''}</div></div>
      <div style="display:flex;align-items:center;gap:10px">
        <span class="amount">${formatMoney(s.cost)}</span>
        <span class="badge ${badge}">${d === 0 ? 'today' : d + 'd'}</span>
      </div>
    </li>`;
  }).join('') : '<p class="empty" style="padding:20px 0">Nothing in the next 30 days.</p>';
}

function renderSubscriptions() {
  const tbody = document.getElementById('sub-tbody');
  const q = document.getElementById('search').value.trim().toLowerCase();
  const cat = document.getElementById('filter-category').value;
  const status = document.getElementById('filter-status').value;

  // Populate categories
  const cats = [...new Set(state.subscriptions.map(s => s.category).filter(Boolean))].sort();
  const filterSel = document.getElementById('filter-category');
  const current = filterSel.value;
  filterSel.innerHTML = '<option value="">All categories</option>' + cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  filterSel.value = current;

  const rows = state.subscriptions.filter(s => {
    if (q && !(
      s.name.toLowerCase().includes(q)
      || (s.category||'').toLowerCase().includes(q)
      || (s.team||'').toLowerCase().includes(q)
      || (s.notes||'').toLowerCase().includes(q)
    )) return false;
    if (cat && s.category !== cat) return false;
    if (status === 'active' && s.active === false) return false;
    if (status === 'paused' && s.active !== false) return false;
    return true;
  });

  // Sort
  const sortKey = uiSort.key;
  const dir = uiSort.dir === 'desc' ? -1 : 1;
  rows.sort((a, b) => {
    let av, bv;
    if (sortKey === 'monthly')      { av = monthlyCost(a); bv = monthlyCost(b); }
    else if (sortKey === 'cost')    { av = a.cost; bv = b.cost; }
    else if (sortKey === 'renewal') { av = parseDate(nextRenewalISO(a))?.getTime() ?? Infinity; bv = parseDate(nextRenewalISO(b))?.getTime() ?? Infinity; }
    else                            { av = (a[sortKey] || '').toString().toLowerCase(); bv = (b[sortKey] || '').toString().toLowerCase(); }
    if (av < bv) return -1 * dir;
    if (av > bv) return  1 * dir;
    return 0;
  });

  // Sort indicators
  document.querySelectorAll('.sub-table thead th[data-sort]').forEach(th => {
    const k = th.dataset.sort;
    th.classList.toggle('sorted', k === sortKey);
    th.classList.toggle('sorted-desc', k === sortKey && uiSort.dir === 'desc');
  });

  const hasSubscriptions = state.subscriptions.length > 0;
  document.getElementById('empty-state').style.display = rows.length ? 'none' : 'block';
  document.getElementById('subscriptions-empty-workspace').hidden = hasSubscriptions;
  document.getElementById('subscriptions-no-matches').hidden = !hasSubscriptions;
  tbody.innerHTML = rows.map(s => {
    const next = nextRenewalISO(s);
    const projected = next && next !== s.renewal;
    return `
    <tr>
      <td><div class="name-cell">
        <div class="avatar" style="background:${avatarColor(s.name)}">${initials(s.name)}</div>
        <div><div style="font-weight:600">${escapeHtml(s.name)}</div>${s.notes ? `<div style="color:var(--text-dim);font-size:11px">${escapeHtml(s.notes)}</div>` : ''}</div>
      </div></td>
      <td>${s.team ? `<span class="team-chip">${escapeHtml(s.team)}</span>` : '<span style="color:var(--text-dim)">-</span>'}</td>
      <td>${escapeHtml(s.category || '-')}</td>
      <td class="num">${formatMoney(s.cost)}</td>
      <td style="text-transform:capitalize">${s.cycle}</td>
      <td class="num">${formatMoney(monthlyCost(s))}</td>
      <td>${next ? formatDate(next) : '-'}${projected ? ' <span class="badge" style="font-size:10px" title="Original date passed; projected forward one cycle">projected</span>' : ''}${renderCancelBy(s)}</td>
      <td>${s.active !== false ? '<span class="badge ok">Active</span>' : '<span class="badge">Paused</span>'}${renderContractBadges(s)}</td>
      <td class="actions-cell">
        <button class="icon-btn" data-edit="${s.id}">Edit</button>
        <button class="icon-btn danger" data-delete="${s.id}">Delete</button>
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openModal(b.dataset.edit));
  tbody.querySelectorAll('[data-delete]').forEach(b => b.onclick = () => deleteSub(b.dataset.delete));
}

function computeNoticeWindow(s) {
  if (!s.contract?.noticeDays || !s.renewal) return null;
  const renewal = nextRenewal(s);
  if (!renewal) return null;
  const cancelBy = new Date(renewal); cancelBy.setDate(cancelBy.getDate() - s.contract.noticeDays);
  const today = new Date(); today.setHours(0,0,0,0);
  const daysLeft = Math.round((cancelBy - today) / 86400000);
  const daysToRenewal = Math.round((renewal - today) / 86400000);
  return { cancelBy, daysLeft, daysToRenewal, renewal };
}

function renderNoticeWindows() {
  const box = document.getElementById('notice-windows');
  const rows = activeSubs()
    .map(s => ({ sub: s, win: computeNoticeWindow(s) }))
    .filter(x => x.win)
    .sort((a, b) => a.win.daysLeft - b.win.daysLeft);

  if (!rows.length) {
    box.innerHTML = `<div class="notice-empty">
      No notice windows yet. Extract a contract in <b>Contracts</b> and attach it to a subscription to see its personalized act-by date here.
    </div>`;
    return;
  }

  box.innerHTML = rows.map(({ sub, win }) => {
    let tier;
    if (win.daysLeft < 0)      tier = 'passed';
    else if (win.daysLeft <= 7)  tier = 'urgent';
    else if (win.daysLeft <= 30) tier = 'warn';
    else                         tier = 'ok';

    const label = win.daysLeft < 0
      ? 'notice window has passed'
      : `to give notice · renews in ${win.daysToRenewal}d`;

    const num = win.daysLeft < 0 ? Math.abs(win.daysLeft) : win.daysLeft;
    const unit = win.daysLeft < 0 ? `day${num === 1 ? '' : 's'} overdue` : `day${num === 1 ? '' : 's'} left`;

    const clauseParts = [`<b>${sub.contract.noticeDays}-day</b> notice`];
    if (sub.contract.termLength) clauseParts.push(`${sub.contract.termLength} term`);
    if (sub.contract.priceCapPct != null) clauseParts.push(`≤${sub.contract.priceCapPct}% cap`);
    if (sub.contract.autoRenew) clauseParts.push('auto-renews');

    return `<button class="notice-card ${tier}" type="button" data-notice-sub="${sub.id}" title="Open ${escapeHtml(sub.name)}">
      <span class="vendor">${escapeHtml(sub.name)}</span>
      <span class="actby">Act by <b>${win.cancelBy.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</b></span>
      <div class="countdown"><span class="num">${num}</span><span class="unit">${unit}</span></div>
      <div class="actby">${label}</div>
      <div class="clause">${clauseParts.join(' · ')}</div>
    </button>`;
  }).join('');
  box.querySelectorAll('[data-notice-sub]').forEach(el => {
    el.onclick = () => openModal(el.dataset.noticeSub);
  });
}

function renderConsumption() {
  const rows = activeSubs()
    .map(s => ({ s, c: consumption(s) }))
    .filter(x => x.c)
    .sort((a, b) => b.c.unusedCostMonthly - a.c.unusedCostMonthly);

  // Stat cards
  document.getElementById('cons-vendors').textContent = rows.length;
  document.getElementById('cons-vendors-sub').textContent = `of ${activeSubs().length} active subscription${activeSubs().length === 1 ? '' : 's'}`;
  const totalSeats    = rows.reduce((s, x) => s + x.c.total, 0);
  const assignedSeats = rows.reduce((s, x) => s + x.c.assigned, 0);
  document.getElementById('cons-assigned').textContent = `${assignedSeats} / ${totalSeats}`;
  // Weighted utilization = utilized-cost / license-cost
  const licenseCost  = rows.reduce((s, x) => s + monthlyCost(x.s), 0);
  const utilizedCost = rows.reduce((s, x) => s + (x.c.utilized / x.c.total) * monthlyCost(x.s), 0);
  const weightedPct  = licenseCost > 0 ? Math.round((utilizedCost / licenseCost) * 100) : 0;
  document.getElementById('cons-util').textContent = licenseCost > 0 ? `${weightedPct}%` : '-';
  const wastedMonthly = rows.reduce((s, x) => s + x.c.unusedCostMonthly, 0);
  document.getElementById('cons-wasted').textContent = formatMoney(wastedMonthly);
  document.getElementById('cons-wasted-sub').textContent = wastedMonthly > 0
    ? `${formatMoney(wastedMonthly * 12)}/yr estimated unused-seat cost`
    : 'no estimated unused-seat cost';

  const tbody = document.getElementById('cons-tbody');
  const empty = document.getElementById('cons-empty');
  empty.style.display = rows.length ? 'none' : 'block';
  tbody.innerHTML = rows.map(({ s, c }) => {
    const fillCls = c.utilizationPct >= 80 ? 'good' : c.utilizationPct >= 60 ? 'mid' : 'bad';
    const rowCls = c.unusedCostMonthly > 0 ? 'wasted' : '';
    return `<tr class="${rowCls}">
      <td><span class="vendor-name">${escapeHtml(s.name)}</span>${s.active === false ? ' <span class="badge">Paused</span>' : ''}</td>
      <td>${s.team ? `<span class="team-chip">${escapeHtml(s.team)}</span>` : '<span style="color:var(--text-dim)">-</span>'}</td>
      <td class="num">${c.total}</td>
      <td class="num">${c.assigned}</td>
      <td class="num">${c.utilized}</td>
      <td class="num">${c.unused}</td>
      <td>
        <div class="util-bar">
          <div class="util-track"><div class="util-fill ${fillCls}" style="width:${c.utilizationPct}%"></div></div>
          <span class="util-pct">${c.utilizationPct}%</span>
        </div>
      </td>
      <td class="num ${c.unusedCostMonthly > 0 ? 'pending-cell gt0' : ''}">${formatMoney(c.unusedCostMonthly)}</td>
      <td class="num ${c.unusedCostMonthly > 0 ? 'pending-cell gt0' : ''}">${formatMoney(c.unusedCostMonthly * 12)}</td>
      <td class="actions-cell"><button class="icon-btn" data-edit-cons="${s.id}">Edit seats</button></td>
    </tr>`;
  }).join('');
  tbody.querySelectorAll('[data-edit-cons]').forEach(b => b.onclick = () => openModal(b.dataset.editCons));
}

function renderVendorTotals() {
  const tbody = document.getElementById('vendor-tbody');
  const empty = document.getElementById('vendor-empty');
  if (!state.subscriptions.length) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';
  const rows = state.subscriptions.map(s => {
    const invs = state.invoices.filter(i => i.subId === s.id);
    const paid = invs.filter(i => i.paidDate).reduce((sum, i) => sum + (Number.isFinite(Number(i.amount)) ? Number(i.amount) : 0), 0);
    const pend = invs.filter(i => !i.paidDate).reduce((sum, i) => sum + (Number.isFinite(Number(i.amount)) ? Number(i.amount) : 0), 0);
    const monthly = monthlyCost(s);
    return { s, invCount: invs.length, paid, pend, total: paid + pend, monthly };
  }).sort((a, b) => b.total - a.total || b.monthly - a.monthly);

  tbody.innerHTML = rows.map(r => {
    const c = consumption(r.s);
    let seatsCell = '<span style="color:var(--text-dim)">-</span>';
    let unusedCell = '<span style="color:var(--text-dim)">-</span>';
    if (c) {
      const cls = c.utilizationPct < 60 ? 'danger' : c.utilizationPct < 80 ? 'warn' : 'ok';
      seatsCell = `<span title="Assigned ${c.assigned} of ${c.total}">${c.utilized}/${c.total}</span> <span class="badge ${cls}">${c.utilizationPct}%</span>`;
      const uc = c.unusedCostMonthly;
      unusedCell = uc > 0 ? `<span class="pending-cell gt0">${formatMoney(uc)}</span>` : formatMoney(0);
    }
    return `
    <tr>
      <td><span class="vendor-name">${escapeHtml(r.s.name)}</span>${r.s.active === false ? ' <span class="badge">Paused</span>' : ''}</td>
      <td>${r.s.team ? `<span class="team-chip">${escapeHtml(r.s.team)}</span>` : '<span style="color:var(--text-dim)">-</span>'}</td>
      <td class="num">${formatMoney(r.monthly)}</td>
      <td class="num">${formatMoney(r.monthly * 12)}</td>
      <td class="num">${seatsCell}</td>
      <td class="num">${unusedCell}</td>
      <td class="num">${r.invCount}</td>
      <td class="num paid-cell ${r.paid > 0 ? 'gt0' : ''}">${formatMoney(r.paid)}</td>
      <td class="num pending-cell ${r.pend > 0 ? 'gt0' : ''}">${formatMoney(r.pend)}</td>
      <td class="num"><b>${formatMoney(r.total)}</b></td>
      <td class="actions-cell"><button class="icon-btn" data-new-inv="${r.s.id}" title="Log invoice for ${escapeHtml(r.s.name)}">+ Invoice</button></td>
    </tr>`;
  }).join('');
  tbody.querySelectorAll('[data-new-inv]').forEach(b => b.onclick = () => openInvModal(null, b.dataset.newInv));
}

function renderInvoices() {
  const tbody = document.getElementById('inv-tbody');
  const empty = document.getElementById('inv-empty');
  const vSel = document.getElementById('inv-filter-vendor');
  const sSel = document.getElementById('inv-filter-status');
  const currentV = vSel.value, currentS = sSel.value;
  vSel.innerHTML = '<option value="">All vendors</option>' + state.subscriptions.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
  vSel.value = currentV;

  const statusRank = { overdue: 0, pending: 1, paid: 2 };
  const rows = state.invoices.filter(i => {
    if (currentV && i.subId !== currentV) return false;
    if (currentS && invoiceStatus(i) !== currentS) return false;
    return true;
  }).sort((a, b) => {
    const sa = statusRank[invoiceStatus(a)], sb = statusRank[invoiceStatus(b)];
    if (sa !== sb) return sa - sb;
    // within status: soonest due first for unpaid, most recent paid first for paid
    const da = parseDate(a.dueDate)?.getTime() ?? Infinity;
    const db = parseDate(b.dueDate)?.getTime() ?? Infinity;
    return invoiceStatus(a) === 'paid' ? db - da : da - db;
  });

  empty.style.display = rows.length ? 'none' : 'block';
  tbody.innerHTML = rows.map(i => {
    const st = invoiceStatus(i);
    const badgeCls = st === 'paid' ? 'ok' : st === 'overdue' ? 'danger' : 'warn';
    const badgeText = st === 'paid' ? `Paid ${formatDate(i.paidDate)}` : st === 'overdue' ? 'Overdue' : 'Pending';
    return `<tr>
      <td>${escapeHtml(subName(i.subId))}</td>
      <td>${subTeam(i.subId) ? `<span class="team-chip">${escapeHtml(subTeam(i.subId))}</span>` : '-'}</td>
      <td>${escapeHtml(i.invoiceNumber || '-')}</td>
      <td>${formatMoney(i.amount)}</td>
      <td>${i.issueDate ? formatDate(i.issueDate) : '-'}</td>
      <td>${formatDate(i.dueDate)}</td>
      <td><span class="badge ${badgeCls}">${badgeText}</span></td>
      <td class="actions-cell">
        ${st !== 'paid' ? `<button class="icon-btn" data-mark-paid="${i.id}">Mark paid</button>` : ''}
        <button class="icon-btn" data-edit-inv="${i.id}">Edit</button>
        <button class="icon-btn danger" data-delete-inv="${i.id}">Delete</button>
      </td>
    </tr>`;
  }).join('');
  tbody.querySelectorAll('[data-mark-paid]').forEach(b => b.onclick = () => markPaid(b.dataset.markPaid));
  tbody.querySelectorAll('[data-edit-inv]').forEach(b => b.onclick = () => openInvModal(b.dataset.editInv));
  tbody.querySelectorAll('[data-delete-inv]').forEach(b => b.onclick = () => deleteInvoice(b.dataset.deleteInv));
}

function openInvModal(id, prefillSubId) {
  const inv = id ? state.invoices.find(i => i.id === id) : null;
  document.getElementById('inv-modal-title').textContent = inv ? 'Edit invoice' : 'Add invoice';
  document.getElementById('inv-id').value = inv?.id || '';
  const subSel = document.getElementById('inv-sub');
  subSel.innerHTML = '<option value="">Choose vendor…</option>' + state.subscriptions.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
  const chosenSubId = inv?.subId || prefillSubId || document.getElementById('inv-filter-vendor')?.value || '';
  subSel.value = chosenSubId;
  // Prefill amount from the sub's stored cost when adding a new invoice
  const prefillSub = chosenSubId ? state.subscriptions.find(s => s.id === chosenSubId) : null;
  document.getElementById('inv-amount').value = inv?.amount ?? (prefillSub?.cost ?? '');
  document.getElementById('inv-number').value = inv?.invoiceNumber || '';
  document.getElementById('inv-issue').value = inv?.issueDate || '';
  document.getElementById('inv-due').value = inv?.dueDate || '';
  document.getElementById('inv-paid').value = inv?.paidDate || '';
  document.getElementById('inv-notes').value = inv?.notes || '';
  document.getElementById('inv-modal').hidden = false;
}
function closeInvModal() { document.getElementById('inv-modal').hidden = true; }

function handleInvSubmit(e) {
  e.preventDefault();
  const subId = document.getElementById('inv-sub').value;
  if (!subId) { alert('Pick a vendor.'); return; }
  const id = document.getElementById('inv-id').value || crypto.randomUUID();
  const inv = {
    id, subId,
    amount: parseFloat(document.getElementById('inv-amount').value) || 0,
    invoiceNumber: document.getElementById('inv-number').value.trim(),
    issueDate: document.getElementById('inv-issue').value || null,
    dueDate: document.getElementById('inv-due').value || null,
    paidDate: document.getElementById('inv-paid').value || null,
    notes: document.getElementById('inv-notes').value.trim(),
  };
  const idx = state.invoices.findIndex(i => i.id === id);
  if (idx >= 0) state.invoices[idx] = inv; else state.invoices.push(inv);
  save();
  renderAll();
  closeInvModal();
}

function markPaid(id) {
  const inv = state.invoices.find(i => i.id === id);
  if (!inv) return;
  inv.paidDate = new Date().toISOString().slice(0, 10);
  save();
  renderAll();
}
function deleteInvoice(id) {
  if (!confirm('Delete this invoice?')) return;
  state.invoices = state.invoices.filter(i => i.id !== id);
  save();
  renderAll();
}

function renderContractBadges(s) {
  if (!s.contract) return '';
  const parts = [];
  if (s.contract.autoRenew) parts.push('<span class="badge warn" title="Auto-renews">Auto-renew</span>');
  if (s.contract.priceCapPct != null) parts.push(`<span class="badge" title="Price-increase cap">≤${s.contract.priceCapPct}%</span>`);
  return parts.length ? `<div class="contract-summary">${parts.join('')}</div>` : '';
}
function renderCancelBy(s) {
  const win = computeNoticeWindow(s);
  if (!win) return '';
  const cls = win.daysLeft < 0 ? 'danger' : win.daysLeft <= 7 ? 'danger' : win.daysLeft <= 30 ? 'warn' : 'ok';
  const label = win.daysLeft < 0
    ? `notice window passed`
    : `cancel by ${win.cancelBy.toLocaleDateString('en-US', { month:'short', day:'numeric' })} · ${win.daysLeft}d left`;
  return `<div style="margin-top:4px"><span class="badge ${cls}" title="Notice period: ${s.contract.noticeDays} days">${label}</span></div>`;
}

function renderRenewals() {
  const cal = document.getElementById('renewal-calendar');
  const now = new Date();
  const months = [0, 1, 2].map(offset => {
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    return { year: d.getFullYear(), month: d.getMonth(), label: d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) };
  });
  cal.innerHTML = months.map(m => {
    const subs = activeSubs()
      .map(s => ({ s, next: nextRenewal(s) }))
      .filter(x => x.next && x.next.getFullYear() === m.year && x.next.getMonth() === m.month)
      .sort((a,b) => a.next - b.next);
    const total = subs.reduce((sum, x) => sum + x.s.cost, 0);
    return `<div class="renewal-month">
      <h3>${m.label} · ${formatMoney(total)}</h3>
      ${subs.length ? '<ul>' + subs.map(({ s, next }) => {
        const win = computeNoticeWindow(s);
        const actby = win && win.daysLeft >= 0
          ? `<div class="day" style="color:var(--warning);margin-top:2px">act by ${win.cancelBy.toLocaleDateString('en-US',{month:'short',day:'numeric'})} · ${win.daysLeft}d</div>`
          : '';
        return `<li>
          <div><div style="font-weight:600">${escapeHtml(s.name)}</div><div class="day">${formatDate(next.toISOString().slice(0,10))}</div>${actby}</div>
          <div style="font-weight:600">${formatMoney(s.cost)}</div>
        </li>`;
      }).join('') + '</ul>' : '<p class="empty" style="padding:16px 0;font-size:12px">No renewals</p>'}
    </div>`;
  }).join('');
}

function renderInsights() {
  const active = activeSubs();
  const top = [...active].sort((a,b) => monthlyCost(b) - monthlyCost(a)).slice(0, 5);
  document.getElementById('top-spend').innerHTML = top.length ? top.map(s => `
    <li>
      <div><div class="name">${escapeHtml(s.name)}</div><div class="meta">${escapeHtml(s.category || 'Uncategorized')}</div></div>
      <span class="amount">${formatMoney(monthlyCost(s))}/mo</span>
    </li>
  `).join('') : '<p class="empty">No data.</p>';

  const byCycle = {};
  active.forEach(s => { byCycle[s.cycle] = (byCycle[s.cycle] || 0) + monthlyCost(s); });
  const entries = Object.entries(byCycle).sort((a,b) => b[1] - a[1]);
  const max = entries[0]?.[1] || 1;
  document.getElementById('cycle-chart').innerHTML = entries.length ? entries.map(([cycle, val]) => `
    <div class="chart-row">
      <span style="text-transform:capitalize">${cycle}</span>
      <div class="chart-bar"><div class="chart-bar-fill" style="--w:${(val/max*100).toFixed(1)}%"></div></div>
      <span class="chart-value">${formatMoney(val)}/mo</span>
    </div>
  `).join('') : '<p class="empty">No data.</p>';

  // Recommendations
  const recos = [];
  const monthly = active.filter(s => s.cycle === 'monthly');
  if (monthly.length >= 3) {
    const savings = monthly.reduce((sum, s) => sum + s.cost * 12 * 0.15, 0);
    recos.push(`💡 <b>Switch monthly plans to yearly.</b> You have ${monthly.length} monthly subscriptions. Annual plans typically save ~15%, roughly <b>${formatMoney(savings)}/year</b>.`);
  }
  const dupCats = Object.entries(active.reduce((acc, s) => { const c = s.category || 'Uncategorized'; acc[c] = (acc[c] || 0) + 1; return acc; }, {})).filter(([,n]) => n >= 3);
  dupCats.forEach(([c, n]) => recos.push(`🔍 <b>${n} tools in ${escapeHtml(c)}.</b> Review whether you need all of them or if one can replace others.`));
  const expensive = active.filter(s => monthlyCost(s) > 100);
  expensive.forEach(s => recos.push(`💸 <b>${escapeHtml(s.name)}</b> is one of your bigger line items at ${formatMoney(monthlyCost(s))}/mo. Confirm active usage.`));
  const soon = active.filter(s => { const d = daysUntil(s.renewal); return d !== null && d >= 0 && d <= 7; });
  soon.forEach(s => recos.push(`⏰ <b>${escapeHtml(s.name)}</b> renews in ${daysUntil(s.renewal)} day(s). Cancel now if you won't use it.`));
  active.forEach(s => {
    if (!s.contract?.autoRenew || !s.contract.noticeDays || !s.renewal) return;
    const renewal = parseDate(s.renewal);
    const cancelBy = new Date(renewal); cancelBy.setDate(cancelBy.getDate() - s.contract.noticeDays);
    const today = new Date(); today.setHours(0,0,0,0);
    const days = Math.round((cancelBy - today) / 86400000);
    if (days >= 0 && days <= 21) {
      recos.push(`📄 <b>${escapeHtml(s.name)}</b> auto-renews and requires ${s.contract.noticeDays} days' notice - decide by <b>${cancelBy.toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' })}</b>.`);
    }
  });
  // Missing renewal dates - the silent failure that breaks everything downstream
  const missingRenewal = active.filter(s => !s.renewal);
  if (missingRenewal.length) {
    recos.push(`🗓️ <b>${missingRenewal.length} subscription${missingRenewal.length === 1 ? '' : 's'} missing a renewal date</b> - add one to enable countdowns and reminders: ${missingRenewal.slice(0,5).map(s => escapeHtml(s.name)).join(', ')}${missingRenewal.length > 5 ? '…' : ''}.`);
  }

  // Price-hike detection: an unpaid invoice > expected per-period cost by ≥5%
  active.forEach(s => {
    const per = periodCost(s);
    if (!per) return;
    const invs = state.invoices.filter(i => i.subId === s.id);
    if (!invs.length) return;
    const latest = invs.sort((a,b) => (parseDate(b.dueDate) || 0) - (parseDate(a.dueDate) || 0))[0];
    if (!latest) return;
    const pctOver = (latest.amount - per) / per;
    if (pctOver >= 0.05) {
      const cap = s.contract?.priceCapPct;
      const capBreached = cap != null && pctOver * 100 > cap;
      const msg = capBreached
        ? `🚨 <b>${escapeHtml(s.name)}</b> latest invoice ${formatMoney(latest.amount)} is ${(pctOver*100).toFixed(1)}% over expected ${formatMoney(per)} - <b>above the ${cap}% contract cap</b>. Push back.`
        : `📈 <b>${escapeHtml(s.name)}</b> latest invoice ${formatMoney(latest.amount)} is ${(pctOver*100).toFixed(1)}% over your saved rate ${formatMoney(per)}${cap != null ? ` (contract cap ${cap}%)` : ''}. Confirm this isn't a stealth increase.`;
      recos.push(msg);
    }
  });

  // Utilization - unused seats
  const wasted = active.map(s => ({ s, c: consumption(s) })).filter(x => x.c && x.c.unusedCostMonthly > 0);
  if (wasted.length) {
    const total = wasted.reduce((sum, x) => sum + x.c.unusedCostMonthly, 0);
    const worst = [...wasted].sort((a,b) => b.c.unusedCostMonthly - a.c.unusedCostMonthly).slice(0, 3);
    recos.push(`💺 <b>${formatMoney(total)}/mo on unused seats</b> across ${wasted.length} vendor${wasted.length === 1 ? '' : 's'}. Biggest offenders: ${worst.map(x => `${escapeHtml(x.s.name)} (${x.c.utilizationPct}% used, ${formatMoney(x.c.unusedCostMonthly)}/mo)`).join(', ')}. Downgrade or reclaim seats before renewal.`);
  }

  // Overdue invoices summary
  const od = state.invoices.filter(i => invoiceStatus(i) === 'overdue');
  if (od.length) {
    const total = od.reduce((s, i) => s + (Number.isFinite(Number(i.amount)) ? Number(i.amount) : 0), 0);
    recos.push(`❗ <b>${od.length} overdue invoice${od.length === 1 ? '' : 's'}</b> totaling ${formatMoney(total)}. Clear or dispute before finance closes the month.`);
  }

  if (!recos.length) recos.push('✅ Nothing jumping out - your subscription mix looks lean.');
  document.getElementById('recos').innerHTML = recos.map(r => `<li style="background:var(--panel-2);padding:12px 14px;border-radius:8px;font-size:13px;line-height:1.5">${r}</li>`).join('');
}

function renderNavCounts() {
  const set = (view, n) => { const el = document.getElementById('nav-count-' + view); if (!el) return; el.textContent = n; el.hidden = !n; };
  set('subscriptions', activeSubs().length);
  set('invoices', state.invoices.filter(i => invoiceStatus(i) !== 'paid').length);
  const alerts = computeAlerts();
  set('alerts', alerts.filter(a => a.status === 'due' || a.status === 'sent' || a.status === 'escalated').length);
  set('renewals', activeSubs().filter(s => { const d = daysUntil(nextRenewalISO(s)); return d !== null && d >= 0 && d <= 90; }).length);
}
function renderAll() {
  renderNavCounts();
  renderUrgencyStrip();
  renderDashboard();
  renderNoticeWindows();
  renderSubscriptions();
  renderInvoices();
  renderConsumption();
  renderTeam();
  renderAlerts();
  renderRenewals();
  renderInsights();
  slackAutoPost();
}

function renderUrgencyStrip() {
  const strip = document.getElementById('urgency-strip');
  const overdueCount = state.invoices.filter(i => invoiceStatus(i) === 'overdue').length;
  const urgentNotice = activeSubs().map(s => computeNoticeWindow(s)).filter(w => w && w.daysLeft >= 0 && w.daysLeft <= 14).length;
  const dueSoon = state.invoices.filter(i => {
    if (invoiceStatus(i) === 'paid') return false;
    const d = daysUntil(i.dueDate);
    return d !== null && d >= 0 && d <= 7;
  }).length;
  const chips = [];
  const alerts = computeAlerts();
  const escalatedAlerts = alerts.filter(a => a.status === 'escalated').length;
  const awaitingAck = alerts.filter(a => a.status === 'sent').length;
  if (overdueCount)     chips.push({ tier: 'danger', view: 'invoices', txt: `${overdueCount} overdue` });
  if (escalatedAlerts)  chips.push({ tier: 'danger', view: 'alerts',   txt: `${escalatedAlerts} escalated` });
  if (awaitingAck)      chips.push({ tier: 'warn',   view: 'alerts',   txt: `${awaitingAck} awaiting ack` });
  if (urgentNotice)     chips.push({ tier: 'warn',   view: 'dashboard',txt: `${urgentNotice} act-by soon` });
  if (dueSoon)          chips.push({ tier: 'warn',   view: 'invoices', txt: `${dueSoon} due in 7d` });
  const wastedMonthly = state.subscriptions.reduce((s, sub) => { const c = consumption(sub); return s + (c ? c.unusedCostMonthly : 0); }, 0);
  if (wastedMonthly > 0) chips.push({ tier: 'warn', view: 'consumption', txt: `${formatMoney(wastedMonthly)}/mo wasted` });
  strip.innerHTML = chips.map(c => `<button class="urgency-chip ${c.tier}" data-goto="${c.view}"><span class="dot"></span>${c.txt}</button>`).join('');
  strip.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => switchView(b.dataset.goto));
}

// -------- modal --------
function openModal(id) {
  const modal = document.getElementById('modal');
  const sub = id ? state.subscriptions.find(s => s.id === id) : null;
  document.getElementById('modal-title').textContent = sub ? 'Edit subscription' : 'Add subscription';
  document.getElementById('f-id').value = sub?.id || '';
  document.getElementById('f-name').value = sub?.name || '';
  document.getElementById('f-cost').value = sub?.cost ?? '';
  document.getElementById('f-cycle').value = sub?.cycle || 'monthly';
  document.getElementById('f-category').value = sub?.category || '';
  document.getElementById('f-renewal').value = sub?.renewal || '';
  document.getElementById('f-team').value = sub?.team || '';
  document.getElementById('f-url').value = sub?.url || '';
  document.getElementById('f-lic-total').value = sub?.licenses ?? '';
  document.getElementById('f-lic-assigned').value = sub?.assigned ?? '';
  document.getElementById('f-lic-utilized').value = sub?.utilized ?? '';
  document.getElementById('f-owner-name').value = sub?.owner?.name || '';
  document.getElementById('f-owner-email').value = sub?.owner?.email || '';
  document.getElementById('f-manager-name').value = sub?.manager?.name || '';
  document.getElementById('f-manager-email').value = sub?.manager?.email || '';
  document.getElementById('f-notes').value = sub?.notes || '';
  document.getElementById('f-active').checked = sub ? sub.active !== false : true;
  modal.hidden = false;
  setTimeout(() => document.getElementById('f-name').focus(), 50);
}
function closeModal() { document.getElementById('modal').hidden = true; }

function handleSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('f-id').value || crypto.randomUUID();
  const sub = {
    id,
    name: document.getElementById('f-name').value.trim(),
    cost: parseFloat(document.getElementById('f-cost').value) || 0,
    cycle: document.getElementById('f-cycle').value,
    category: document.getElementById('f-category').value.trim(),
    renewal: document.getElementById('f-renewal').value || null,
    team: document.getElementById('f-team').value.trim(),
    url: document.getElementById('f-url').value.trim(),
    licenses:  parseInt(document.getElementById('f-lic-total').value, 10) || null,
    assigned:  parseInt(document.getElementById('f-lic-assigned').value, 10) || null,
    utilized:  parseInt(document.getElementById('f-lic-utilized').value, 10) || null,
    owner: {
      name: document.getElementById('f-owner-name').value.trim(),
      email: document.getElementById('f-owner-email').value.trim(),
    },
    manager: {
      name: document.getElementById('f-manager-name').value.trim(),
      email: document.getElementById('f-manager-email').value.trim(),
    },
    notes: document.getElementById('f-notes').value.trim(),
    active: document.getElementById('f-active').checked,
    contract: state.subscriptions.find(x => x.id === id)?.contract || null,
  };
  const idx = state.subscriptions.findIndex(s => s.id === id);
  const isNew = idx < 0;
  if (isNew) {
    const limit = PLANS[currentPlan()].subLimit;
    if (state.subscriptions.length >= limit) {
      if (confirm(`Free plan is capped at ${limit} subscriptions. Contact us about annual plans?`)) {
        window.open('mailto:hello@saasspendtrack.com?subject=Annual%20plan%20availability', '_blank', 'noopener');
      }
      return;
    }
  }
  if (idx >= 0) state.subscriptions[idx] = sub;
  else state.subscriptions.push(sub);
  save();
  renderAll();
  closeModal();
}

function deleteSub(id) {
  const sub = state.subscriptions.find(s => s.id === id);
  if (!sub) return;
  const invCount = state.invoices.filter(i => i.subId === id).length;
  const msg = invCount ? `Delete "${sub.name}" and ${invCount} invoice(s)?` : `Delete "${sub.name}"?`;
  if (!confirm(msg)) return;
  state.subscriptions = state.subscriptions.filter(s => s.id !== id);
  state.invoices = state.invoices.filter(i => i.subId !== id);
  // Clean up alertLog entries keyed by this subscription (subId:trigger:renewalISO)
  const prefix = id + ':';
  for (const k of Object.keys(state.alertLog)) {
    if (k.startsWith(prefix)) delete state.alertLog[k];
  }
  // Same for auto-sent alert dedup log
  for (const k of Object.keys(state.settings.autoSentAlerts)) {
    if (k.startsWith(prefix)) delete state.settings.autoSentAlerts[k];
  }
  save();
  renderAll();
}

// -------- alerts --------
const ALERT_TRIGGERS = [90, 60, 30]; // days before renewal
const ACK_GRACE_DAYS = 3;

function alertKey(subId, trigger, renewalISO) { return `${subId}:${trigger}:${renewalISO}`; }

// Returns the flat list of computed alerts for all active subs with a
// renewal date and an owner email. Each entry is: { sub, trigger, fireOn,
// renewalOn, log, status }.
function computeAlerts() {
  const today = new Date(); today.setHours(0,0,0,0);
  const out = [];
  activeSubs().forEach(sub => {
    if (!sub.owner?.email) return;
    const renewal = nextRenewal(sub);
    if (!renewal) return;
    const renewalISO = localDateISO(renewal);
    ALERT_TRIGGERS.forEach(trigger => {
      const fireOn = new Date(renewal); fireOn.setDate(fireOn.getDate() - trigger);
      const key = alertKey(sub.id, trigger, renewalISO);
      const log = state.alertLog[key] || {};
      let status;
      if (log.ackAt) {
        status = 'acknowledged';
      } else if (fireOn > today) {
        status = 'scheduled';
      } else {
        // Trigger has fired. Auto-mark sentAt on first read if the log is empty.
        if (!log.sentAt) log.sentAt = fireOn.toISOString().slice(0, 10);
        const daysSinceFire = Math.round((today - fireOn) / 86400000);
        if (daysSinceFire >= ACK_GRACE_DAYS) status = 'escalated';
        else status = 'sent';
      }
      out.push({ sub, trigger, fireOn, renewalOn: renewal, key, log, status });
    });
  });
  out.sort((a, b) => a.fireOn - b.fireOn);
  return out;
}

function acknowledgeAlert(key, actor) {
  const log = state.alertLog[key] || {};
  log.ackAt = new Date().toISOString().slice(0, 10);
  log.ackBy = actor || 'user';
  state.alertLog[key] = log;
  save(); renderAll();
}
function escalateAlert(key) {
  const log = state.alertLog[key] || {};
  log.escalatedAt = new Date().toISOString().slice(0, 10);
  if (!log.sentAt) log.sentAt = log.escalatedAt;
  state.alertLog[key] = log;
  save(); renderAll();
}
function unacknowledgeAlert(key) {
  const log = state.alertLog[key] || {};
  delete log.ackAt; delete log.ackBy;
  state.alertLog[key] = log;
  save(); renderAll();
}

function alertRecipients(a) {
  if (a.status === 'escalated' && a.sub.manager?.email) {
    return { to: [a.sub.manager.email], cc: a.sub.owner?.email ? [a.sub.owner.email] : [], primary: a.sub.manager };
  }
  return { to: a.sub.owner?.email ? [a.sub.owner.email] : [], cc: [], primary: a.sub.owner };
}
function alertSubject(a) {
  return `Renewal decision needed: ${a.sub.name} in ${a.trigger} days (${formatMoney(a.sub.cost)})`;
}
function alertBody(a) {
  const win = computeNoticeWindow(a.sub);
  const lines = [
    `${a.sub.name} renews on ${formatDate(a.renewalOn.toISOString().slice(0,10))} - ${a.trigger} days from ${formatDate(a.fireOn.toISOString().slice(0,10))}.`,
    ``,
    `Amount: ${formatMoney(a.sub.cost)} / ${a.sub.cycle}`,
    a.sub.team ? `Team: ${a.sub.team}` : null,
    a.sub.category ? `Category: ${a.sub.category}` : null,
    a.sub.contract?.autoRenew ? `Contract: auto-renews${a.sub.contract.noticeDays ? `, requires ${a.sub.contract.noticeDays} days' notice to cancel` : ''}` : null,
    a.sub.contract?.priceCapPct != null ? `Price-increase cap: ${a.sub.contract.priceCapPct}%` : null,
    win && win.daysLeft >= 0 ? `Act by: ${formatDate(win.cancelBy.toISOString().slice(0,10))} (${win.daysLeft} days from today)` : null,
    ``,
    `Please decide: renew, renegotiate, or cancel. Reply to acknowledge.`,
    a.status === 'escalated' ? `\nThis is an ESCALATION - the owner did not acknowledge within ${ACK_GRACE_DAYS} days.` : ``,
  ].filter(x => x !== null);
  return lines.join('\n');
}
function alertMailto(a) {
  const r = alertRecipients(a);
  if (!r.to.length) return null;
  const params = new URLSearchParams();
  params.set('subject', alertSubject(a));
  params.set('body', alertBody(a));
  if (r.cc.length) params.set('cc', r.cc.join(','));
  return `mailto:${r.to.join(',')}?${params.toString().replace(/\+/g, '%20')}`;
}
function alertSlackPayload(a) {
  const r = alertRecipients(a);
  const audience = r.primary ? `<@${r.primary.name || 'owner'}>` : '';
  return {
    text: `Renewal decision needed - ${a.sub.name}`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: `${a.status === 'escalated' ? '🚨 ESCALATION · ' : ''}${a.sub.name} renews in ${a.trigger} days` } },
      { type: 'section', fields: [
        { type: 'mrkdwn', text: `*Amount:*\n${formatMoney(a.sub.cost)} / ${a.sub.cycle}` },
        { type: 'mrkdwn', text: `*Renews:*\n${formatDate(a.renewalOn.toISOString().slice(0,10))}` },
        { type: 'mrkdwn', text: `*Owner:*\n${a.sub.owner?.name || a.sub.owner?.email || '-'}` },
        { type: 'mrkdwn', text: `*Team:*\n${a.sub.team || '-'}` },
      ] },
      { type: 'section', text: { type: 'mrkdwn', text: `${audience} Please decide - renew, renegotiate, or cancel. Then acknowledge in SaaS Spend Track.` } },
    ],
  };
}
function copyToClipboard(text, btn) {
  navigator.clipboard.writeText(text).then(() => {
    if (btn) {
      const o = btn.textContent;
      btn.textContent = 'Copied ✓';
      setTimeout(() => { btn.textContent = o; }, 1200);
    }
  }, () => alert('Copy failed. Selection is in your clipboard? Try again.'));
}

function statusPill(status) {
  const map = {
    scheduled:    { cls: '',       txt: 'Scheduled' },
    sent:         { cls: 'warn',   txt: 'Awaiting ack' },
    escalated:    { cls: 'danger', txt: 'Escalated' },
    acknowledged: { cls: 'ok',     txt: 'Acknowledged' },
  }[status] || { cls: '', txt: status };
  return `<span class="badge ${map.cls}">${map.txt}</span>`;
}

function renderAlerts() {
  const alerts = computeAlerts();
  const filter = document.getElementById('alert-filter').value;
  const filtered = alerts.filter(a => {
    if (!filter) return true;
    if (filter === 'due') return a.status === 'sent' || a.status === 'escalated';
    return a.status === filter;
  });

  document.getElementById('alerts-scheduled').textContent   = alerts.filter(a => a.status === 'scheduled').length;
  document.getElementById('alerts-due').textContent         = alerts.filter(a => (a.status === 'sent' || a.status === 'escalated') && !a.log.ackAt).length;
  document.getElementById('alerts-awaiting').textContent    = alerts.filter(a => a.status === 'sent').length;
  document.getElementById('alerts-escalated').textContent   = alerts.filter(a => a.status === 'escalated').length;

  const empty = document.getElementById('alerts-empty');
  const tbody = document.getElementById('alerts-tbody');
  empty.style.display = filtered.length ? 'none' : 'block';
  if (!filtered.length) { tbody.innerHTML = ''; return; }

  tbody.innerHTML = filtered.map((a, idx) => {
    const owner = a.sub.owner;
    const mgr = a.sub.manager;
    const ownerCell = owner?.email
      ? `<div class="alert-contact"><b>${escapeHtml(owner.name || owner.email)}</b><br>${escapeHtml(owner.email)}</div>`
      : `<div class="alert-contact missing">No owner set</div>`;
    const mgrCell = mgr?.email
      ? `<div class="alert-contact"><b>${escapeHtml(mgr.name || mgr.email)}</b><br>${escapeHtml(mgr.email)}</div>`
      : `<div class="alert-contact missing">No manager set</div>`;

    const canSend = alertMailto(a) !== null;
    const isAck = a.status === 'acknowledged';
    const hasSlack = !!slackWebhook();
    const actions = [
      canSend ? `<a class="icon-btn" href="${alertMailto(a)}" title="Compose email in your mail app">Email</a>` : '',
      hasSlack
        ? `<button class="icon-btn" data-slack-send="${idx}" title="Post this alert to your Slack channel">Send to Slack</button>`
        : `<button class="icon-btn" data-slack="${idx}" title="Copy Slack Block Kit JSON">Copy Slack JSON</button>`,
      isAck
        ? `<button class="icon-btn" data-unack="${a.key}">Undo ack</button>`
        : `<button class="icon-btn" data-ack="${a.key}">Acknowledge</button>`,
      (!isAck && a.status !== 'escalated' && mgr?.email) ? `<button class="icon-btn danger" data-esc="${a.key}">Escalate now</button>` : '',
    ].filter(Boolean).join('');

    const trigCls = a.trigger === 30 ? 'd30' : a.trigger === 60 ? 'd60' : 'd90';
    const fireISO = a.fireOn.toISOString().slice(0, 10);
    const renewISO = localDateISO(a.renewalOn);
    const dayFromNow = Math.round((a.fireOn - new Date(new Date().setHours(0,0,0,0))) / 86400000);
    const fireLabel = dayFromNow > 0 ? `in ${dayFromNow}d` : dayFromNow === 0 ? 'today' : `${Math.abs(dayFromNow)}d ago`;

    return `<tr>
      <td><b>${escapeHtml(a.sub.name)}</b>${a.sub.team ? `<div class="alert-contact">${escapeHtml(a.sub.team)}</div>` : ''}</td>
      <td><span class="alert-trigger ${trigCls}">T-${a.trigger}d</span></td>
      <td>${formatDate(fireISO)}<div class="alert-contact">${fireLabel}</div></td>
      <td>${formatDate(renewISO)}<div class="alert-contact">${formatMoney(a.sub.cost)}</div></td>
      <td>${ownerCell}</td>
      <td>${mgrCell}</td>
      <td>${statusPill(a.status)}${a.log.ackAt ? `<div class="alert-contact">${escapeHtml(a.log.ackAt)}</div>` : a.log.escalatedAt ? `<div class="alert-contact">escalated ${escapeHtml(a.log.escalatedAt)}</div>` : ''}</td>
      <td><div class="alert-actions">${actions}</div></td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('[data-ack]').forEach(b => b.onclick = () => acknowledgeAlert(b.dataset.ack));
  tbody.querySelectorAll('[data-unack]').forEach(b => b.onclick = () => unacknowledgeAlert(b.dataset.unack));
  tbody.querySelectorAll('[data-esc]').forEach(b => b.onclick = () => { if (confirm('Escalate to manager now?')) escalateAlert(b.dataset.esc); });
  tbody.querySelectorAll('[data-slack]').forEach(b => {
    const a = filtered[+b.dataset.slack];
    b.onclick = () => copyToClipboard(JSON.stringify(alertSlackPayload(a), null, 2), b);
  });
  tbody.querySelectorAll('[data-slack-send]').forEach(b => {
    const a = filtered[+b.dataset.slackSend];
    b.onclick = () => slackSendAlert(a, b);
  });
}

function icsDate(d) {
  const iso = new Date(d).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  return iso;
}
function downloadIcs() {
  const alerts = computeAlerts().filter(a => a.status !== 'acknowledged');
  if (!alerts.length) { alert('No unacknowledged alerts to export.'); return; }
  const now = new Date();
  const events = alerts.map(a => {
    const start = new Date(a.fireOn); start.setHours(9, 0, 0, 0);
    const end = new Date(start); end.setHours(9, 30, 0, 0);
    const uid = `alert-${a.key}@saasspendtrack`;
    const desc = alertBody(a).replace(/\n/g, '\\n');
    return [
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${icsDate(now)}`,
      `DTSTART:${icsDate(start)}`,
      `DTEND:${icsDate(end)}`,
      `SUMMARY:${alertSubject(a).replace(/[\n,;]/g, ' ')}`,
      `DESCRIPTION:${desc}`,
      a.sub.owner?.email ? `ATTENDEE;CN=${(a.sub.owner.name || a.sub.owner.email).replace(/[,;]/g,' ')}:mailto:${a.sub.owner.email}` : null,
      `BEGIN:VALARM`,
      `TRIGGER:-PT9H`,
      `ACTION:DISPLAY`,
      `DESCRIPTION:${alertSubject(a).replace(/[\n,;]/g, ' ')}`,
      `END:VALARM`,
      'END:VEVENT',
    ].filter(Boolean).join('\r\n');
  }).join('\r\n');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SaaS Spend Track//EN',
    'CALSCALE:GREGORIAN',
    events,
    'END:VCALENDAR',
  ].join('\r\n');
  downloadFile('saas-spendtrack-alerts.ics', ics, 'text/calendar;charset=utf-8');
}

// -------- integrations: Slack --------
function slackWebhook() { return state.settings.slackWebhook || ''; }
async function slackSend(payload) {
  const url = slackWebhook();
  if (!url) throw new Error('No webhook configured.');
  // Slack incoming webhooks return CORS headers that allow browser POSTs.
  // Response body is usually 'ok' plaintext.
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Slack ${res.status}: ${text || 'error'}`);
  return text;
}
async function slackTest(btn) {
  const status = document.getElementById('slack-status');
  status.textContent = ''; status.className = 'integ-status';
  if (!slackWebhook()) { status.textContent = 'Add a webhook URL first.'; status.className = 'integ-status err'; return; }
  btn.disabled = true;
  try {
    await slackSend({
      text: '✅ SaaS Spend Track connected.',
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*✅ SaaS Spend Track is connected.* Renewal alerts will land here.' } }],
    });
    status.textContent = 'Delivered.';
    status.className = 'integ-status ok';
  } catch (e) {
    status.textContent = e.message;
    status.className = 'integ-status err';
  } finally { btn.disabled = false; }
}
async function slackSendAlert(a, btn) {
  if (!slackWebhook()) {
    window.alert('Configure a Slack webhook in Integrations first.');
    return;
  }
  const orig = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    await slackSend(alertSlackPayload(a));
    if (btn) btn.textContent = 'Sent ✓';
  } catch (e) {
    if (btn) btn.textContent = 'Failed';
    console.error(e);
  } finally {
    if (btn) setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 1400);
  }
}
// Auto-post: called after computeAlerts on renderAll. Fires once per alert key.
async function slackAutoPost() {
  if (!state.settings.slackAuto || !slackWebhook()) return;
  const alerts = computeAlerts();
  const dueForAuto = alerts.filter(a =>
    (a.status === 'sent' || a.status === 'escalated') &&
    !state.settings.autoSentAlerts[a.key]
  );
  for (const a of dueForAuto) {
    try {
      await slackSend(alertSlackPayload(a));
      state.settings.autoSentAlerts[a.key] = new Date().toISOString();
    } catch (e) {
      console.warn('Auto-post failed for', a.key, e);
      break; // don't hammer a bad webhook
    }
  }
  save();
}

// -------- integrations: bulk contract import --------
let stagedImports = [];

function parseFilename(name) {
  // "HubSpot_MSA_2026.txt" -> "HubSpot MSA 2026" -> best-effort vendor: first token
  const base = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  const vendor = base.split(/\s+/)[0] || base;
  return { vendor, base };
}

async function readContractFile(f) {
  const isPdf = /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  if (isPdf) {
    try {
      return { file: f, text: await extractTextFromPdf(await f.arrayBuffer()), error: null };
    } catch (e) {
      return { file: f, text: '', error: e.message };
    }
  }
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res({ file: f, text: r.result, error: null });
    r.onerror = () => res({ file: f, text: '', error: 'File read failed' });
    r.readAsText(f);
  });
}

async function stageContractFiles(files) {
  const results = await Promise.all([...files].map(readContractFile));
  results.forEach(({ file, text, error }) => {
    const { vendor } = parseFilename(file.name);
    if (error) {
      stagedImports.push({
        id: crypto.randomUUID(),
        filename: file.name,
        name: vendor,
        extracted: { renewalType: null, noticePeriod: null, termLength: null, priceCap: null },
        error,
        textLen: 0,
      });
      return;
    }
    const extracted = extractContract(text);
    stagedImports.push({
      id: crypto.randomUUID(),
      filename: file.name,
      name: vendor,
      extracted,
      textLen: text.length,
    });
  });
  renderImportPreview();
}

function renderImportPreview() {
  const box = document.getElementById('import-preview');
  const confirmBtn = document.getElementById('import-confirm');
  if (!stagedImports.length) {
    box.hidden = true;
    confirmBtn.disabled = true;
    return;
  }
  box.hidden = false;
  confirmBtn.disabled = false;
  box.innerHTML = stagedImports.map(s => {
    let detected;
    if (s.error) {
      detected = `<span style="color:var(--danger)">${escapeHtml(s.error)}</span>`;
    } else {
      const bits = [];
      if (s.extracted.renewalType) bits.push(s.extracted.renewalType.value);
      if (s.extracted.noticePeriod) bits.push(`${s.extracted.noticePeriod.days}d notice`);
      if (s.extracted.termLength) bits.push(s.extracted.termLength.value);
      if (s.extracted.priceCap) bits.push(`≤${s.extracted.priceCap.pct}% cap`);
      detected = bits.length ? bits.join(' · ') : '<span style="color:var(--warning)">no clauses detected</span>';
    }
    return `<div class="stage-row">
      <div><div class="stage-name">${escapeHtml(s.name)}</div><div class="stage-meta">${escapeHtml(s.filename)} · ${detected}</div></div>
      <button class="stage-drop" data-drop="${s.id}">remove</button>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-drop]').forEach(b => b.onclick = () => {
    stagedImports = stagedImports.filter(s => s.id !== b.dataset.drop);
    renderImportPreview();
  });
}

function confirmImport() {
  if (!stagedImports.length) return;
  stagedImports.forEach(s => {
    if (s.error) return;
    // Skip duplicates by name
    if (state.subscriptions.some(x => x.name.toLowerCase() === s.name.toLowerCase())) return;
    const e = s.extracted;
    const contract = (e.renewalType || e.noticePeriod || e.termLength || e.priceCap) ? {
      renewalType: e.renewalType?.value || null,
      autoRenew: e.renewalType?.value === 'Auto-renew',
      noticeDays: e.noticePeriod?.days || null,
      termLength: e.termLength?.value || null,
      priceCapPct: e.priceCap?.pct ?? null,
    } : null;
    state.subscriptions.push({
      id: crypto.randomUUID(),
      name: s.name,
      cost: 0,
      cycle: 'monthly',
      category: '',
      team: '',
      renewal: null,
      notes: `Imported from ${s.filename}`,
      active: true,
      contract,
    });
  });
  const n = stagedImports.length;
  stagedImports = [];
  save();
  renderAll();
  renderImportPreview();
  alert(`Staged ${n} subscription${n === 1 ? '' : 's'}. Add a cost and renewal date in the Subscriptions tab to activate alerts.`);
  switchView('subscriptions');
}

// -------- team directory: CSV / TSV parsing --------
// Parses delimited text with quoted fields and doubled-up quotes ("").
function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === delimiter) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (field !== '' || row.length) { row.push(field); rows.push(row); }
        row = []; field = '';
        if (c === '\r' && text[i + 1] === '\n') i++;
      } else field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
function detectDelimiter(text) {
  const line = text.split(/\r?\n/, 1)[0] || '';
  const commas = (line.match(/,/g) || []).length;
  const tabs   = (line.match(/\t/g) || []).length;
  return tabs > commas ? '\t' : ',';
}
// Fuzzy column-name matcher - accepts "employee_id", "Employee ID", "EmpID", etc.
function pickColumn(headers, candidates) {
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  for (const cand of candidates) {
    const idx = headers.findIndex(h => norm(h) === norm(cand));
    if (idx >= 0) return idx;
  }
  for (const cand of candidates) {
    const idx = headers.findIndex(h => norm(h).includes(norm(cand)));
    if (idx >= 0) return idx;
  }
  return -1;
}

function importEmployeesFromText(text) {
  const rows = parseDelimited(text, detectDelimiter(text)).filter(r => r.length && r.some(c => c && c.trim()));
  if (rows.length < 2) throw new Error('Need at least a header row and one employee row.');
  const headers = rows[0].map(h => h.trim());
  const idxId    = pickColumn(headers, ['Employee ID', 'EmpID', 'ID', 'Employee Number', 'Emp No']);
  const idxEmail = pickColumn(headers, ['Email', 'Work Email', 'Business Email', 'Email Address']);
  const idxTitle = pickColumn(headers, ['Title', 'Job Title', 'Role', 'Position']);
  const idxDept  = pickColumn(headers, ['Department', 'Team', 'Dept', 'Division', 'Business Unit']);
  const idxName  = pickColumn(headers, ['Name', 'Full Name', 'Employee Name', 'First Name']);
  if (idxEmail < 0 && idxId < 0) throw new Error('Need at least an Email or Employee ID column.');
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const email = (idxEmail >= 0 ? r[idxEmail] : '').trim();
    const empId = (idxId    >= 0 ? r[idxId]    : '').trim();
    if (!email && !empId) continue;
    out.push({
      id: crypto.randomUUID(),
      employeeId: empId,
      email,
      name:  idxName  >= 0 ? (r[idxName]  || '').trim() : '',
      title: idxTitle >= 0 ? (r[idxTitle] || '').trim() : '',
      department: idxDept >= 0 ? (r[idxDept] || '').trim() : '',
    });
  }
  state.employees = out;
  save(); renderAll();
  return out.length;
}

// Roll-up: for each department in the directory, count employees + join to
// subscriptions where sub.team === department, sum monthly cost.
function teamRollup() {
  const rows = [];
  const empByDept = {};
  state.employees.forEach(e => {
    const d = e.department || 'Unassigned';
    (empByDept[d] = empByDept[d] || []).push(e);
  });
  const subsByTeam = {};
  activeSubs().forEach(s => {
    const t = s.team || 'Unassigned';
    (subsByTeam[t] = subsByTeam[t] || []).push(s);
  });
  const allDepts = new Set([...Object.keys(empByDept), ...Object.keys(subsByTeam)]);
  for (const dept of allDepts) {
    const emps = empByDept[dept] || [];
    const subs = subsByTeam[dept] || [];
    const monthly = subs.reduce((sum, s) => sum + monthlyCost(s), 0);
    const perEmp = emps.length > 0 ? monthly / emps.length : 0;
    const top = [...subs].sort((a, b) => monthlyCost(b) - monthlyCost(a))[0];
    rows.push({
      dept,
      employees: emps.length,
      tools: subs.length,
      monthly,
      perEmp,
      top: top?.name || null,
      orphan: subs.length > 0 && emps.length === 0,
    });
  }
  rows.sort((a, b) => b.monthly - a.monthly);
  return rows;
}

function renderTeam() {
  // Stat cards
  const emps = state.employees;
  const depts = new Set(emps.map(e => e.department).filter(Boolean));
  const totalMonthlyActive = activeSubs().reduce((s, sub) => s + monthlyCost(sub), 0);
  animateNumber(document.getElementById('team-stat-count'), emps.length, fmtInt);
  document.getElementById('team-stat-count-sub').textContent = emps.length ? 'active in directory' : 'upload to populate';
  animateNumber(document.getElementById('team-stat-depts'), depts.size, fmtInt);
  const perEmp = emps.length ? totalMonthlyActive / emps.length : 0;
  animateNumber(document.getElementById('team-stat-per'), perEmp, fmtMoney);

  const rollup = teamRollup();
  const orphan = rollup.filter(r => r.orphan).reduce((s, r) => s + r.monthly, 0);
  animateNumber(document.getElementById('team-stat-orphan'), orphan, fmtMoney);
  const orphanCount = rollup.filter(r => r.orphan).length;
  document.getElementById('team-stat-orphan-sub').textContent = orphanCount
    ? `${orphanCount} team${orphanCount === 1 ? '' : 's'} not in directory`
    : 'every team is covered';

  // Department filter
  const filterSel = document.getElementById('team-filter-dept');
  const current = filterSel.value;
  const sortedDepts = [...depts].sort();
  filterSel.innerHTML = '<option value="">All departments</option>' + sortedDepts.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('');
  filterSel.value = current;
  const filter = filterSel.value;

  // Employees table
  const tbody = document.getElementById('team-tbody');
  const empty = document.getElementById('team-empty');
  const rowsE = filter ? emps.filter(e => e.department === filter) : emps;
  empty.style.display = rowsE.length ? 'none' : 'block';
  tbody.innerHTML = rowsE.map(e => `
    <tr>
      <td>${escapeHtml(e.employeeId || '-')}</td>
      <td><b>${escapeHtml(e.email || '-')}</b>${e.name ? `<div class="alert-contact">${escapeHtml(e.name)}</div>` : ''}</td>
      <td>${escapeHtml(e.title || '-')}</td>
      <td>${e.department ? `<span class="emp-dept-chip">${escapeHtml(e.department)}</span>` : '<span style="color:var(--text-dim)">-</span>'}</td>
      <td class="actions-cell"><button class="icon-btn danger" data-drop-emp="${e.id}">Remove</button></td>
    </tr>
  `).join('');
  tbody.querySelectorAll('[data-drop-emp]').forEach(b => b.onclick = () => {
    state.employees = state.employees.filter(e => e.id !== b.dataset.dropEmp);
    save(); renderAll();
    toast('Employee removed', 'success');
  });

  // Roll-up table
  const rollTbody = document.getElementById('team-rollup-tbody');
  const rollEmpty = document.getElementById('team-rollup-empty');
  rollEmpty.style.display = rollup.length ? 'none' : 'block';
  rollTbody.innerHTML = rollup.map(r => `
    <tr>
      <td><b>${escapeHtml(r.dept)}</b>${r.orphan ? ' <span class="badge warn" title="Tools tagged to this team but no employees in directory">orphan</span>' : ''}</td>
      <td class="num">${r.employees}</td>
      <td class="num">${r.tools}</td>
      <td class="num">${formatMoney(r.monthly)}</td>
      <td class="num">${r.employees > 0 ? formatMoney(r.perEmp) : '<span class="rollup-orphan">n/a</span>'}</td>
      <td>${r.top ? `<span class="rollup-top">${escapeHtml(r.top)}</span>` : '-'}</td>
    </tr>
  `).join('');
}

function seedTeam() {
  state.employees = SAMPLE_EMPLOYEES.map(e => ({ id: crypto.randomUUID(), employeeId: e[0], email: e[1], name: e[2], title: e[3], department: e[4] }));
  save(); renderAll();
  toast(`Loaded ${state.employees.length} sample employees.`, 'success');
}

// -------- integrations: SSO / ERP request stub --------
function requestEnterprise(kind, statusEl) {
  statusEl.textContent = `Request logged - we'll reach out to enable ${kind}.`;
  statusEl.className = 'integ-status ok';
}
function exportErpCsv() {
  // Combined header including vendor + AP-ready invoice rows.
  const headers = ['vendor','vendor_email','team','category','cycle','recurring_amount','contract_end_date','notice_days','price_cap_pct','last_paid_amount','last_paid_date','last_invoice_number','open_ap_amount'];
  const rows = state.subscriptions.map(s => {
    const invs = state.invoices.filter(i => i.subId === s.id);
    const paid = invs.filter(i => i.paidDate).sort((a,b) => (parseDate(b.paidDate) || 0) - (parseDate(a.paidDate) || 0));
    const open = invs.filter(i => !i.paidDate).reduce((sum, i) => sum + (Number.isFinite(Number(i.amount)) ? Number(i.amount) : 0), 0);
    const last = paid[0];
    return [
      s.name, s.owner?.email || '', s.team || '', s.category || '', s.cycle, s.cost,
      nextRenewalISO(s) || '', s.contract?.noticeDays ?? '', s.contract?.priceCapPct ?? '',
      last?.amount ?? '', last?.paidDate || '', last?.invoiceNumber || '', open || 0,
    ];
  });
  const csv = [headers, ...rows].map(r => r.map(csvEscape).join(',')).join('\n');
  downloadFile('erp-ready-vendors.csv', csv, 'text/csv;charset=utf-8');
}

// -------- PDF text extraction --------
// Lightweight browser-side PDF text extractor. Uses DecompressionStream to
// inflate FlateDecode streams and pulls text from PDF content operators.
// Works for text-based PDFs (most e-signed / native-exported contracts);
// scanned images need OCR and we bail with a helpful error.

async function inflateBytes(bytes) {
  const blob = new Blob([bytes]);
  const stream = blob.stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); total += value.length;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

function decodePdfStringLit(s) {
  return s
    .replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t')
    .replace(/\\b/g, '\b').replace(/\\f/g, '\f')
    .replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\')
    .replace(/\\(\d{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
}

function decodePdfHex(hex) {
  hex = hex.replace(/\s+/g, '');
  if (hex.length % 2) hex += '0';
  let str = '';
  for (let i = 0; i < hex.length; i += 2) str += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
  return str;
}

function extractPdfOperators(content) {
  const out = [];
  // Text-showing operators: Tj, TJ, ', "
  // Case (a): (literal) Tj  or  (literal) '  or  (literal) "
  const litRe = /\(((?:\\[\s\S]|[^\\()])*)\)\s*(?:Tj|TJ|'|")/g;
  let m;
  while ((m = litRe.exec(content))) out.push(decodePdfStringLit(m[1]));
  // Case (b): [ (a) 25 (b) -10 (c) ] TJ
  const arrRe = /\[([\s\S]*?)\]\s*TJ/g;
  while ((m = arrRe.exec(content))) {
    const inner = m[1];
    const innerLit = /\(((?:\\[\s\S]|[^\\()])*)\)/g;
    const innerHex = /<([0-9A-Fa-f\s]+)>/g;
    let sm;
    while ((sm = innerLit.exec(inner))) out.push(decodePdfStringLit(sm[1]));
    while ((sm = innerHex.exec(inner))) out.push(decodePdfHex(sm[1]));
  }
  // Case (c): <hex> Tj
  const hexRe = /<([0-9A-Fa-f\s]+)>\s*(?:Tj|'|")/g;
  while ((m = hexRe.exec(content))) out.push(decodePdfHex(m[1]));
  return out.join(' ');
}

async function extractTextFromPdf(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
    throw new Error('Not a PDF file (missing %PDF header)');
  }
  // Latin-1 view of the binary - every byte becomes one JS char so regex works
  let raw = '';
  const CHUNK = 65536;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    raw += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }

  const parts = [];
  const streamRe = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
  let m;
  while ((m = streamRe.exec(raw))) {
    // Find the object dictionary preceding this stream
    const dictEnd = m.index;
    const dictStart = raw.lastIndexOf('<<', dictEnd);
    const dict = dictStart >= 0 ? raw.slice(dictStart, dictEnd) : '';
    let body = m[1];
    if (/\/Filter\s*(?:\/FlateDecode|\[\s*\/FlateDecode)/.test(dict) || /\/FlateDecode/.test(dict)) {
      try {
        const buf = new Uint8Array(body.length);
        for (let i = 0; i < body.length; i++) buf[i] = body.charCodeAt(i) & 0xff;
        const infl = await inflateBytes(buf);
        body = '';
        for (let i = 0; i < infl.length; i += CHUNK) {
          body += String.fromCharCode.apply(null, infl.subarray(i, i + CHUNK));
        }
      } catch (_) { continue; } // skip streams we can't decompress
    } else if (/\/Filter\s*\//.test(dict) && !/\/FlateDecode/.test(dict)) {
      // Non-Flate filter (LZW / DCT / JBIG2) - image or exotic, skip
      continue;
    }
    if (/Tj|TJ|'|"/.test(body)) {
      parts.push(extractPdfOperators(body));
    }
  }

  let text = parts.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  if (!text || text.length < 40) {
    throw new Error("Couldn't extract text - the PDF may be a scanned image or use unsupported encoding. Try copying the text into the box, or use a text-based export.");
  }
  return text;
}

// -------- contract extractor --------
// Rule-based clause extractor. Returns { field: { value, snippet } | null }.
const WORD_NUMS = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12, twenty:20, thirty:30, sixty:60, ninety:90 };
function wordToNum(s) { if (!s) return null; s = s.toLowerCase(); return WORD_NUMS[s] ?? (isNaN(+s) ? null : +s); }

function findMatch(text, patterns) {
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m;
  }
  return null;
}
function snippetAround(text, matchIndex, matchLen, radius = 90) {
  const start = Math.max(0, matchIndex - radius);
  const end = Math.min(text.length, matchIndex + matchLen + radius);
  let s = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) s = '…' + s;
  if (end < text.length) s = s + '…';
  return s;
}

function extractRenewalType(text) {
  const negative = [
    /\b(shall|will|does)\s+not\s+(automatically\s+)?renew\b/i,
    /\bno\s+auto(matic)?[-\s]?renewal\b/i,
    /\brenewal\s+(only\s+)?upon\s+(mutual\s+)?(written\s+)?(consent|agreement)\b/i,
    /\brequires\s+(mutual\s+)?(written\s+)?(consent|agreement)\s+to\s+renew\b/i,
  ];
  const positive = [
    /\bautomatically\s+renew(s|ed|al)?\b/i,
    /\bauto[-\s]?renew(s|ed|al)?\b/i,
    /\b(shall|will)\s+renew\s+for\s+(successive|additional)\b/i,
    /\bevergreen\b/i,
    /\brenewal\s+term(s)?\b/i,
  ];
  const nm = findMatch(text, negative);
  if (nm) return { value: 'Manual renewal', snippet: snippetAround(text, nm.index, nm[0].length) };
  const pm = findMatch(text, positive);
  if (pm) return { value: 'Auto-renew', snippet: snippetAround(text, pm.index, pm[0].length) };
  return null;
}

function extractNoticePeriod(text) {
  // Prefer parenthetical number: "sixty (60) days"
  const patterns = [
    /\((\d{1,3})\)\s*(day|week|month)s?['’]?\s+(prior\s+|advance\s+)?(written\s+)?notice/i,
    /(?:at\s+least\s+|no\s+less\s+than\s+|minimum\s+of\s+|not\s+less\s+than\s+)?(\d{1,3})\s+(day|week|month)s?['’]?\s+(prior\s+|advance\s+)?(written\s+)?notice/i,
    /(?:at\s+least\s+|no\s+less\s+than\s+)?(thirty|sixty|ninety|forty[-\s]five|one\s+hundred(?:\s+twenty)?)\s+(day|week|month)s?['’]?\s+(prior\s+|advance\s+)?(written\s+)?notice/i,
    /notice\s+of\s+(?:at\s+least\s+|no\s+less\s+than\s+)?(?:\w+\s+)?\((\d{1,3})\)\s*(day|week|month)s?/i,
    /notice\s+of\s+(?:at\s+least\s+|no\s+less\s+than\s+)?(\d{1,3}|thirty|sixty|ninety)\s+(day|week|month)s?/i,
    /(\d{1,3})\s+(day|week|month)s?\s+before\s+(the\s+)?(end|expiration|renewal)/i,
  ];
  const m = findMatch(text, patterns);
  if (!m) return null;
  const rawNum = m[1].replace(/[-\s]+/g, ' ').trim();
  let num = wordToNum(rawNum);
  if (num === null) {
    if (/forty\s*five/i.test(rawNum)) num = 45;
    else if (/one\s+hundred\s+twenty/i.test(rawNum)) num = 120;
    else if (/one\s+hundred/i.test(rawNum)) num = 100;
  }
  if (num === null) return null;
  const unit = m[2].toLowerCase();
  const days = unit.startsWith('day') ? num : unit.startsWith('week') ? num * 7 : num * 30;
  return { value: `${num} ${unit}${num === 1 ? '' : 's'} (~${days} days)`, days, snippet: snippetAround(text, m.index, m[0].length) };
}

function extractTermLength(text) {
  // Prefer parenthetical form: "two (2) years"
  const patterns = [
    /initial\s+term[^.]{0,80}?\((\d+)\)\s*(month|year)s?/i,
    /initial\s+term[^.]{0,80}?(one|two|three|four|five|six|seven|eight|nine|ten)\s+(month|year)s?/i,
    /initial\s+term[^.]{0,80}?(\d+)\s+(month|year)s?/i,
    /(?:subscription|service)\s+term\s+of\s+\(?(\d+)\)?\s*(month|year)s?/i,
    /(?:subscription|service)\s+term\s+of\s+(one|two|three|four|five)\s+(month|year)s?/i,
    /term\s+of\s+\(?(\d+)\)?\s*(month|year)s?/i,
    /(\d+|one|two|three|four|five)[-\s](year|month)\s+(initial\s+)?term/i,
  ];
  const m = findMatch(text, patterns);
  if (!m) return null;
  const num = wordToNum(m[1]);
  if (num === null) return null;
  const unit = m[2].toLowerCase();
  return { value: `${num} ${unit}${num === 1 ? '' : 's'}`, months: unit === 'year' ? num * 12 : num, snippet: snippetAround(text, m.index, m[0].length) };
}

function extractPriceCap(text) {
  const patterns = [
    /(?:price|fee|rate|charges?)\s+(?:increase[s]?|escalation|adjustment)[^.]{0,160}?(?:not\s+(?:to\s+)?exceed|shall\s+not\s+exceed|capped\s+at|limited\s+to|no\s+more\s+than)[^.]{0,40}?\((\d+(?:\.\d+)?)\s*%\)/i,
    /(?:price|fee|rate|charges?)\s+(?:increase[s]?|escalation|adjustment)[^.]{0,160}?(?:not\s+(?:to\s+)?exceed|shall\s+not\s+exceed|capped\s+at|limited\s+to|no\s+more\s+than)[^.]{0,40}?(\d+(?:\.\d+)?)\s*%/i,
    /(?:annual\s+)?(?:increase|escalation)[^.]{0,120}?(?:capped\s+at|limited\s+to|not\s+(?:to\s+)?exceed)[^.]{0,20}?(\d+(?:\.\d+)?)\s*%/i,
    /(\d+(?:\.\d+)?)\s*%\s+(?:annual\s+)?(?:cap|maximum)\s+on\s+(?:price|fee|rate)/i,
    /(?:price|fee|rate)[^.]{0,60}(?:will\s+not|shall\s+not)\s+increase[^.]{0,60}?(\d+(?:\.\d+)?)\s*%/i,
  ];
  const m = findMatch(text, patterns);
  if (!m) return null;
  return { value: `${m[1]}%`, pct: parseFloat(m[1]), snippet: snippetAround(text, m.index, m[0].length) };
}

function extractContract(text) {
  return {
    renewalType: extractRenewalType(text),
    noticePeriod: extractNoticePeriod(text),
    termLength: extractTermLength(text),
    priceCap: extractPriceCap(text),
  };
}

function renderExtract(result) {
  const items = [
    { key: 'renewalType', label: 'Renewal type', missing: 'Not detected - assume auto-renew and confirm with counterparty.' },
    { key: 'noticePeriod', label: 'Notice period to cancel', missing: 'Not detected.' },
    { key: 'termLength', label: 'Term length', missing: 'Not detected.' },
    { key: 'priceCap', label: 'Price-escalation cap', missing: 'No cap detected - renewal price could rise unlimited.' },
  ];
  const box = document.getElementById('extract-results');
  box.innerHTML = items.map(it => {
    const r = result[it.key];
    if (r) return `<div class="extract-item">
      <span class="label">${it.label}</span>
      <span class="value">${escapeHtml(r.value)}</span>
      <span class="snippet">${escapeHtml(r.snippet)}</span>
    </div>`;
    return `<div class="extract-item miss">
      <span class="label">${it.label}</span>
      <span class="value">${escapeHtml(it.missing)}</span>
    </div>`;
  }).join('');

  // Populate attach dropdown
  const found = Object.values(result).some(v => v);
  const attach = document.getElementById('attach-row');
  attach.hidden = !found;
  if (found) {
    const sel = document.getElementById('attach-sub');
    const btn = document.getElementById('attach-btn');
    if (state.subscriptions.length === 0) {
      sel.innerHTML = '<option value="">No subscriptions yet - add one first</option>';
      sel.disabled = true;
      btn.disabled = true;
    } else {
      sel.innerHTML = '<option value="">Attach to subscription…</option>' +
        state.subscriptions.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
      sel.disabled = false;
      btn.disabled = false;
    }
  }
  window._lastExtract = result;
}

function attachToSub() {
  const id = document.getElementById('attach-sub').value;
  const result = window._lastExtract;
  if (!result) { alert('Extract clauses first.'); return; }
  if (!id) { alert('Pick a subscription from the dropdown first.'); return; }
  const sub = state.subscriptions.find(s => s.id === id);
  if (!sub) { alert('That subscription no longer exists.'); return; }
  sub.contract = {
    renewalType: result.renewalType?.value || null,
    autoRenew: result.renewalType?.value === 'Auto-renew',
    noticeDays: result.noticePeriod?.days || null,
    termLength: result.termLength?.value || null,
    priceCapPct: result.priceCap?.pct ?? null,
  };
  save();
  renderAll();
  switchView('subscriptions');
  toast(`Saved contract terms to ${sub.name}`, 'success');
}

const SAMPLE_CONTRACT = `MASTER SUBSCRIPTION AGREEMENT

Section 4. Term and Renewal. The initial term of this Agreement shall be two (2) years commencing on the Effective Date (the "Initial Term"). Thereafter, this Agreement shall automatically renew for successive one-year renewal terms unless either party provides at least sixty (60) days' prior written notice of non-renewal before the end of the then-current term.

Section 5. Fees. Fees for the Services are set forth in the applicable Order Form. Provider may increase the Fees upon renewal; provided, however, that any such price increase shall not exceed seven percent (7%) per annum over the Fees charged in the immediately preceding term.

Section 12. Termination for Convenience. Customer may terminate this Agreement for convenience only at the end of the then-current term by providing the notice described in Section 4.`;

// -------- utils --------
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// -------- sample data: a 150-person B2B SaaS company, 25 vendors --------
const SAMPLE_EMPLOYEES = [
  ['E-001','priya.rao@acme.com','Priya Rao','VP Marketing','Marketing'],
  ['E-002','alex.kim@acme.com','Alex Kim','Head of Operations','Ops'],
  ['E-003','sam.patel@acme.com','Sam Patel','People Partner','People'],
  ['E-004','jordan.lee@acme.com','Jordan Lee','Director of Sales','Sales'],
  ['E-005','rina.shah@acme.com','Rina Shah','Staff Engineer','Engineering'],
  ['E-006','mike.chen@acme.com','Mike Chen','DevOps Lead','Engineering'],
  ['E-007','ana.diaz@acme.com','Ana Diaz','Head of Design','Design'],
  ['E-008','lisa.wong@acme.com','Lisa Wong','Growth Marketing Manager','Marketing'],
  ['E-009','omar.nasri@acme.com','Omar Nasri','Sales Development Manager','Sales'],
  ['E-010','eva.silva@acme.com','Eva Silva','VP Engineering','Engineering'],
  ['E-011','dev.menon@acme.com','Dev Menon','Finance Controller','Finance'],
  ['E-012','tara.oconnell@acme.com','Tara O\'Connell','Head of Customer Success','Customer Success'],
  ['E-013','ravi.iyer@acme.com','Ravi Iyer','IT Administrator','IT'],
  ['E-014','nina.park@acme.com','Nina Park','Security Engineer','Engineering'],
  ['E-015','leo.brandt@acme.com','Leo Brandt','Data Lead','Engineering'],
  ['E-016','maya.fernandes@acme.com','Maya Fernandes','Legal Counsel','Finance'],
];
const EMP = Object.fromEntries(SAMPLE_EMPLOYEES.map(e => [e[0], { name: e[2], email: e[1] }]));

// [name, cost, cycle, category, team, renewalOffsetDays, ownerId, managerId, licenses, assigned, utilized, contract{renewalType, noticeDays, termLength, priceCapPct}, notes, url, active]
const SAMPLE_VENDORS = [
  ['Salesforce Sales Cloud', 54000, 'yearly', 'CRM', 'Sales', 98, 'E-004','E-002', 45, 43, 31, ['Auto-renew', 60, '12 months', 7], 'Enterprise edition, 45 seats. Price uplift capped at 7% per MSA s.4.2.', 'https://salesforce.com', true],
  ['HubSpot Marketing Hub', 3200, 'monthly', 'Marketing', 'Marketing', 44, 'E-001','E-002', 10, 10, 6, ['Auto-renew', 30, '12 months', 5], 'Professional tier. Contacts tier 50k.', 'https://hubspot.com', true],
  ['Slack', 2437.5, 'monthly', 'Communication', 'Ops', 47, 'E-002','E-011', 195, 188, 174, ['Auto-renew', 30, '12 months', null], 'Business+ plan. True-up quarterly.', 'https://slack.com', true],
  ['Google Workspace', 2880, 'monthly', 'Productivity', 'IT', 74, 'E-013','E-002', 200, 196, 196, ['Auto-renew', 30, '12 months', null], 'Business Standard, annual commit billed monthly.', 'https://workspace.google.com', true],
  ['Microsoft 365', 1875, 'monthly', 'Productivity', 'IT', 143, 'E-013','E-002', 75, 60, 38, ['Auto-renew', 30, '12 months', null], 'E3 licences for finance and sales ops. Overlaps with Google Workspace.', 'https://microsoft.com', true],
  ['Zoom', 5988, 'yearly', 'Communication', 'Sales', 64, 'E-004','E-002', 60, 58, 41, ['Auto-renew', 60, '12 months', 10], 'Business plan with webinar add-on.', 'https://zoom.us', true],
  ['Notion', 1200, 'monthly', 'Productivity', 'Ops', 92, 'E-002','E-011', 150, 150, 121, ['Auto-renew', 30, '12 months', null], 'Plus plan, company wiki.', 'https://notion.so', true],
  ['Figma', 2700, 'monthly', 'Design', 'Design', 27, 'E-007','E-010', 36, 36, 22, ['Auto-renew', 30, '12 months', null], 'Organization plan. 14 editor seats unused since the Q3 reorg.', 'https://figma.com', true],
  ['GitHub Enterprise', 2310, 'monthly', 'Development', 'Engineering', 88, 'E-010','E-002', 110, 105, 98, ['Auto-renew', 60, '12 months', 5], 'Enterprise Cloud with Advanced Security.', 'https://github.com', true],
  ['Atlassian Jira + Confluence', 1890, 'monthly', 'Development', 'Engineering', 131, 'E-010','E-002', 135, 130, 112, ['Auto-renew', 30, '12 months', 5], 'Cloud Premium.', 'https://atlassian.com', true],
  ['AWS', 18400, 'monthly', 'Infrastructure', 'Engineering', 201, 'E-006','E-010', null, null, null, ['Evergreen', 0, 'Month to month', null], 'Pay as you go plus 1-year savings plan on EC2 and RDS.', 'https://aws.amazon.com', true],
  ['Datadog', 7200, 'monthly', 'Observability', 'Engineering', 101, 'E-006','E-010', 120, 96, 71, ['Auto-renew', 90, '12 months', 8], 'Infra + APM + logs. Committed 120 hosts; running 96.', 'https://datadoghq.com', true],
  ['Snowflake', 32000, 'quarterly', 'Data', 'Engineering', 128, 'E-015','E-010', null, null, null, ['Auto-renew', 90, '24 months', 0], 'Capacity contract, 2-year term. Overage billed at list.', 'https://snowflake.com', true],
  ['Okta', 1620, 'monthly', 'Security', 'IT', 66, 'E-013','E-002', 180, 176, 176, ['Auto-renew', 60, '12 months', 7], 'Workforce Identity, SSO + MFA.', 'https://okta.com', true],
  ['1Password', 1536, 'yearly', 'Security', 'IT', 212, 'E-013','E-002', 160, 152, 139, ['Auto-renew', 30, '12 months', null], 'Business plan.', 'https://1password.com', true],
  ['Zendesk', 4400, 'monthly', 'Support', 'Customer Success', 55, 'E-012','E-002', 40, 38, 29, ['Auto-renew', 60, '12 months', 6], 'Suite Professional. Seats added for the summer intern cohort never removed.', 'https://zendesk.com', true],
  ['Intercom', 2950, 'monthly', 'Support', 'Customer Success', 118, 'E-012','E-002', 25, 22, 19, ['Auto-renew', 30, '12 months', null], 'Overlaps with Zendesk on live chat.', 'https://intercom.com', true],
  ['Gong', 38400, 'yearly', 'Sales Intelligence', 'Sales', 112, 'E-004','E-002', 30, 30, 24, ['Auto-renew', 90, '12 months', 10], 'Revenue intelligence. 90-day notice, renewal uplift capped at 10%.', 'https://gong.io', true],
  ['Apollo.io', 1188, 'monthly', 'Sales Intelligence', 'Sales', 84, 'E-009','E-004', 12, 12, 11, ['Auto-renew', 30, '12 months', null], 'Professional, 12 seats, export credits included.', 'https://apollo.io', true],
  ['LinkedIn Sales Navigator', 1799.4, 'monthly', 'Sales Intelligence', 'Sales', 36, 'E-009','E-004', 18, 18, 9, ['Auto-renew', 30, '12 months', null], 'Advanced. Half the SDR seats inactive 30+ days.', 'https://linkedin.com', true],
  ['DocuSign', 4800, 'yearly', 'Legal', 'Finance', 163, 'E-016','E-011', 15, 15, 12, ['Auto-renew', 60, '12 months', 5], 'Business Pro. Envelope cap 1,000/yr.', 'https://docusign.com', true],
  ['Rippling', 3000, 'monthly', 'HR', 'People', 155, 'E-003','E-002', 200, 200, 200, ['Auto-renew', 60, '12 months', 5], 'HRIS + payroll + device management.', 'https://rippling.com', true],
  ['Greenhouse', 14000, 'yearly', 'HR', 'People', 71, 'E-003','E-002', 20, 18, 7, ['Auto-renew', 60, '12 months', 8], 'Recruiting ATS. Hiring freeze since September; usage down sharply.', 'https://greenhouse.io', true],
  ['Segment', 1200, 'monthly', 'Analytics', 'Marketing', 97, 'E-008','E-001', null, null, null, ['Auto-renew', 30, '12 months', null], 'Team plan, 10k MTU. Consider consolidating into Snowflake pipelines.', 'https://segment.com', true],
  ['Anthropic Claude for Work', 1500, 'monthly', 'AI / LLM', 'Engineering', 81, 'E-005','E-010', 50, 50, 47, ['Auto-renew', 30, '12 months', null], 'Team plan for engineering and product.', 'https://claude.ai', true],
  ['Adobe Creative Cloud', 1079.4, 'monthly', 'Design', 'Marketing', 229, 'E-008','E-001', 12, 12, 5, ['Auto-renew', 30, '12 months', null], 'All Apps. Marketing uses Figma for most work now.', 'https://adobe.com', true],
  ['Vercel', 450, 'monthly', 'Development', 'Engineering', 12, 'E-005','E-010', 15, 14, 14, ['Evergreen', 0, 'Month to month', null], 'Pro team for marketing site and docs.', 'https://vercel.com', true],
  ['Loom', 150, 'monthly', 'Communication', 'Customer Success', 33, 'E-012','E-002', 12, 12, 3, ['Auto-renew', 30, '12 months', null], 'Paused: team moved to Zoom clips. Cancel before renewal.', 'https://loom.com', false],
];

function buildSampleState() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const iso = (d) => d.toISOString().slice(0, 10);
  const shift = (days) => { const d = new Date(today); d.setDate(d.getDate() + days); return iso(d); };
  const subs = SAMPLE_VENDORS.map(v => {
    const [name, cost, cycle, category, team, off, ownerId, mgrId, lic, asg, util, c, notes, url, active] = v;
    const sub = {
      id: crypto.randomUUID(), name, cost, cycle, category, team, renewal: shift(off), notes, url, active,
      owner: EMP[ownerId], manager: EMP[mgrId],
    };
    if (lic) { sub.licenses = lic; sub.assigned = asg; sub.utilized = util; }
    if (c) sub.contract = { renewalType: c[0], autoRenew: c[0] === 'Auto-renew', noticeDays: c[1] || null, termLength: c[2], priceCapPct: c[3] };
    return sub;
  });
  const byName = (n) => subs.find(s => s.name === n).id;
  const prefix = (n) => n.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
  const invoices = [];
  let seq = 4100;
  const inv = (vendor, amount, issuedAgo, dueInDays, paidAgo, notes = '') => {
    invoices.push({ id: crypto.randomUUID(), subId: byName(vendor), amount,
      invoiceNumber: `${prefix(vendor)}-${seq++}`, issueDate: shift(-issuedAgo), dueDate: shift(-issuedAgo + dueInDays),
      paidDate: paidAgo === null ? null : shift(-paidAgo), notes });
  };
  // Monthly vendors: last 3 months paid, current month pending
  const monthly = ['Slack','Google Workspace','HubSpot Marketing Hub','Datadog','AWS','Zendesk','Notion','GitHub Enterprise','Okta','Figma','Rippling','Intercom','Atlassian Jira + Confluence','Microsoft 365','Apollo.io','LinkedIn Sales Navigator','Anthropic Claude for Work','Segment'];
  monthly.forEach((v, i) => {
    const cost = subs.find(s => s.name === v).cost;
    inv(v, cost, 95 + (i % 5), 30, 62 + (i % 4));
    inv(v, cost, 64 + (i % 5), 30, 33 + (i % 4));
    inv(v, cost, 34 + (i % 5), 30, 4 + (i % 3));
  });
  // Current cycle: pending and a few overdue
  inv('AWS', 18940.22, 6, 30, null, 'Usage ran over savings plan');
  inv('Slack', 2437.5, 4, 30, null);
  inv('Datadog', 7612, 8, 30, null, 'Overage on log ingestion');
  inv('HubSpot Marketing Hub', 3200, 3, 30, null);
  inv('Zendesk', 4400, 12, 30, null);
  inv('Google Workspace', 2880, 2, 30, null);
  inv('Figma', 2700, 41, 30, null, 'Disputed: seat count');
  inv('Microsoft 365', 1875, 38, 30, null, 'Routed to wrong AP inbox');
  inv('Intercom', 2950, 46, 30, null);
  // Annual / quarterly vendors
  inv('Salesforce Sales Cloud', 54000, 327, 45, 290, 'FY annual');
  inv('Gong', 38400, 338, 30, 320, 'Annual');
  inv('Snowflake', 32000, 92, 30, 70, 'Q3 capacity');
  inv('Snowflake', 32000, 2, 30, null, 'Q4 capacity');
  inv('Zoom', 5988, 301, 30, 282, 'Annual');
  inv('Greenhouse', 14000, 324, 30, 300, 'Annual');
  inv('DocuSign', 4800, 202, 30, 190, 'Annual');
  inv('1Password', 1536, 153, 30, 140, 'Annual');
  inv('Adobe Creative Cloud', 1079.4, 20, 30, 5);
  inv('Vercel', 450, 15, 30, 2);
  inv('Loom', 150, 50, 30, 30, 'Final month before pause');
  const employees = SAMPLE_EMPLOYEES.map(e => ({ id: crypto.randomUUID(), employeeId: e[0], email: e[1], name: e[2], title: e[3], department: e[4] }));
  return { subs, invoices, employees };
}

function seed(opts = {}) {
  if (!opts.silent && state.subscriptions.length && !confirm('Replace current data with the sample company (25 vendors, invoices, team)?')) return;
  const { subs, invoices, employees } = buildSampleState();
  state.subscriptions = subs;
  state.invoices = invoices;
  state.employees = employees;
  state.alertLog = {};
  state.settings.autoSentAlerts = {};
  state.settings.seededOnce = true;
  // Acknowledge most already-fired alerts so the queue reflects a team that mostly keeps up.
  const liveVendors = new Set(['Zendesk', 'Figma', 'Greenhouse', 'LinkedIn Sales Navigator', 'Datadog']);
  computeAlerts().forEach(a => {
    if (a.status === 'scheduled') return;
    if (liveVendors.has(a.sub.name) && a.trigger <= 60) return; // leave these for the owner / escalation
    const ackOn = new Date(a.fireOn); ackOn.setDate(ackOn.getDate() + 1);
    state.alertLog[a.key] = { sentAt: a.fireOn.toISOString().slice(0, 10), ackAt: ackOn.toISOString().slice(0, 10), ackBy: a.sub.owner?.name || 'owner' };
  });
  save();
  renderAll();
  if (!opts.silent) toast('Loaded sample company: 25 vendors, 71 invoices, 16 employees.', 'success');
}

function csvEscape(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
function exportSubscriptionsCsv() {
  const headers = ['name','team','category','cost','currency','cycle','monthly_cost','renewal','next_projected_renewal','auto_renew','notice_days','term_length','price_cap_pct','url','notes','active'];
  const rows = state.subscriptions.map(s => [
    s.name, s.team || '', s.category || '', s.cost, s.currency || workspaceCurrency(), s.cycle,
    monthlyCostInOriginalCurrency(s).toFixed(2), s.renewal || '', nextRenewalISO(s) || '',
    s.contract?.autoRenew ?? '', s.contract?.noticeDays ?? '', s.contract?.termLength || '',
    s.contract?.priceCapPct ?? '', s.url || '', s.notes || '', s.active !== false ? 'yes' : 'no',
  ]);
  const csv = [headers, ...rows].map(r => r.map(csvEscape).join(',')).join('\n');
  downloadFile('subscriptions.csv', csv, 'text/csv;charset=utf-8');
}
function exportInvoicesCsv() {
  const headers = ['vendor','team','invoice_number','amount','currency','issue_date','due_date','paid_date','status','notes'];
  const rows = state.invoices.map(i => [
    subName(i.subId), subTeam(i.subId), i.invoiceNumber || '', i.amount, i.currency || workspaceCurrency(),
    i.issueDate || '', i.dueDate || '', i.paidDate || '', invoiceStatus(i), i.notes || '',
  ]);
  const csv = [headers, ...rows].map(r => r.map(csvEscape).join(',')).join('\n');
  downloadFile('invoices.csv', csv, 'text/csv;charset=utf-8');
}

function exportJson() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'saas-spendtrack-export.json';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
function validateWorkspaceBackup(data) {
  if (!data || !Array.isArray(data.subscriptions)) throw new Error('The backup must include subscriptions.');
  for (const key of ['subscriptions', 'invoices', 'employees']) {
    if (key in data && (!Array.isArray(data[key]) ||
        data[key].some(record => !record || typeof record !== 'object' || Array.isArray(record)))) {
      throw new Error('Invalid ' + key + ' in the backup.');
    }
  }
  if ('settings' in data && (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings))) {
    throw new Error('Invalid workspace settings in the backup.');
  }

  const records = [...data.subscriptions, ...(data.invoices || [])];
  const currentCode = workspaceCurrency();
  const code = data.settings?.currency ?? (records.length ? 'USD' : currentCode);
  const supported = Intl.supportedValuesOf?.('currency');
  if (typeof code !== 'string' || !/^[A-Z]{3}$/.test(code) || (supported && !supported.includes(code))) {
    throw new Error('The backup uses an unsupported workspace currency.');
  }
  if ((state.subscriptions.length || state.invoices.length) && code !== currentCode) {
    throw new Error('The backup currency differs from the current workspace currency (' + currentCode + ').');
  }
  if (records.some(({ currency }) => currency != null && currency !== '' &&
      (typeof currency !== 'string' || currency.toUpperCase() !== code))) {
    throw new Error('The backup contains subscriptions or invoices with conflicting currency labels.');
  }

  const settings = { ...(data.settings ?? state.settings) };
  if (data.settings?.currency != null || settings.currency != null) settings.currency = code;
  return { ...data, settings };
}

async function importJson(file) {
  const revision = _localEditCounter;
  try {
    const data = JSON.parse(await file.text());
    if (!_serverHydrated || _serverSaveBlocked || _legacyImportPending || _draftRecoveryPending ||
        revision !== _localEditCounter) {
      throw new Error('The workspace is unavailable for restore or changed while reading the backup.');
    }
    const backup = validateWorkspaceBackup(data);
    state = backup;
    ensureStateShape();
    save();
    renderPlanBadge();
    renderPricing();
    renderAll();
    toast('Backup loaded. Workspace changes are queued to save.', 'info');
  } catch (err) {
    alert('Could not import: ' + err.message);
  }
}
function clearAll() {
  if (!confirm('Delete ALL subscriptions and invoices? This cannot be undone.')) return;
  // Preserve settings - clearing data shouldn't disconnect Slack or reset the plan.
  const preservedSettings = state.settings;
  state = { subscriptions: [], invoices: [], employees: [], alertLog: {}, settings: preservedSettings };
  ensureStateShape();
  // Also clear the auto-sent alert dedup log so future alerts fire cleanly.
  state.settings.autoSentAlerts = {};
  save();
  renderPlanBadge();
  renderPricing();
  renderAll();
}

// -------- wiring --------
const PAGE_TITLES = window.PAGE_TITLES = { dashboard: 'Dashboard', subscriptions: 'Subscriptions', invoices: 'Invoices', consumption: 'Licence usage', team: 'Team directory', alerts: 'Alerts', renewals: 'Renewals', contracts: 'Contract terms', risk: 'Risk analytics', playbook: 'Clause playbook', integrations: 'Integrations', roadmap: 'Integration roadmap', backlog: 'Product backlog', insights: 'Insights', analytics: 'Analytics', pricing: 'Plans' };
const VIEWS = ['dashboard', 'subscriptions', 'invoices', 'consumption', 'team', 'alerts', 'renewals', 'contracts', 'risk', 'playbook', 'integrations', 'roadmap', 'backlog', 'insights', 'analytics', 'pricing'];
function switchView(name, opts = {}) {
  if (!VIEWS.includes(name)) name = 'dashboard';
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === name));
  const crumb = document.getElementById('page-crumb');
  if (crumb) crumb.textContent = PAGE_TITLES[name] || name;
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  if (!opts.replaceHistory) {
    const target = '#' + name;
    if (location.hash !== target) history.pushState({ view: name }, '', target);
  }
}
function viewFromHash() {
  const raw = (location.hash || '').replace(/^#/, '');
  return VIEWS.includes(raw) ? raw : 'dashboard';
}

function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('saasspendtrack.theme', t); } catch (_) {}
}
document.addEventListener('DOMContentLoaded', () => {
  load();
  try { applyTheme(localStorage.getItem('saasspendtrack.theme') || 'light'); } catch (_) { applyTheme('light'); }
  const tt = document.getElementById('theme-toggle');
  if (tt) tt.addEventListener('click', () => applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'));
  // New workspaces start empty; sample company data is added only by explicit user action.
  renderPlanBadge();
  renderPricing();
  renderAll();
  syncFromServer();

  document.getElementById('plan-badge').addEventListener('click', () => switchView('pricing'));
  document.querySelectorAll('.bt-opt').forEach(b => {
    b.addEventListener('click', () => applyBillingCycle(b.dataset.bill));
  });

  // Restore view from URL hash on load (deep-linking + reload safety)
  switchView(viewFromHash(), { replaceHistory: true });
  window.addEventListener('popstate', () => switchView(viewFromHash(), { replaceHistory: true }));
  window.addEventListener('hashchange', () => switchView(viewFromHash(), { replaceHistory: true }));

  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => switchView(t.dataset.view)));
  document.getElementById('add-btn').addEventListener('click', () => openModal(null));
  document.getElementById('cancel-btn').addEventListener('click', closeModal);
  document.getElementById('sub-form').addEventListener('submit', handleSubmit);
  document.getElementById('modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal') closeModal();
  });
  document.getElementById('search').addEventListener('input', renderSubscriptions);
  document.getElementById('filter-category').addEventListener('change', renderSubscriptions);
  document.getElementById('filter-status').addEventListener('change', renderSubscriptions);
  document.getElementById('clear-subscription-filters').addEventListener('click', () => {
    const search = document.getElementById('search');
    search.value = '';
    document.getElementById('filter-category').value = '';
    document.getElementById('filter-status').value = '';
    renderSubscriptions();
    search.focus();
  });

  document.querySelectorAll('.stat-card[data-goto]').forEach(card => {
    card.addEventListener('click', () => {
      const target = card.dataset.goto;
      if (target === 'subscriptions') {
        if (card.dataset.activeOnly === '1') document.getElementById('filter-status').value = 'active';
        renderSubscriptions();
      } else if (target === 'invoices' && card.dataset.invStatus) {
        document.getElementById('inv-filter-status').value = card.dataset.invStatus;
        renderInvoices();
      }
      switchView(target);
    });
  });
  document.querySelectorAll('.sub-table thead th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (uiSort.key === k) uiSort.dir = uiSort.dir === 'asc' ? 'desc' : 'asc';
      else { uiSort.key = k; uiSort.dir = (k === 'cost' || k === 'monthly') ? 'desc' : 'asc'; }
      renderSubscriptions();
    });
  });
  document.getElementById('seed-btn').addEventListener('click', seed);
  document.getElementById('export-btn').addEventListener('click', exportJson);
  document.getElementById('csv-subs-btn').addEventListener('click', exportSubscriptionsCsv);
  document.getElementById('csv-invs-btn').addEventListener('click', exportInvoicesCsv);
  document.getElementById('import-btn').addEventListener('click', () => document.getElementById('import-file').click());
  document.getElementById('import-file').addEventListener('change', (e) => {
    if (e.target.files[0]) importJson(e.target.files[0]);
    e.target.value = '';
  });
  document.getElementById('clear-btn').addEventListener('click', clearAll);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeInvModal(); } });

  document.getElementById('extract-btn').addEventListener('click', () => {
    const text = document.getElementById('contract-text').value;
    if (!text.trim()) { alert('Paste some contract text first.'); return; }
    renderExtract(extractContract(text));
  });
  document.getElementById('clear-contract').addEventListener('click', () => {
    document.getElementById('contract-text').value = '';
    document.getElementById('extract-results').innerHTML = '<p class="empty" style="padding:20px 0;font-size:13px">Paste text and click <b>Extract clauses</b>.</p>';
    document.getElementById('attach-row').hidden = true;
  });
  document.getElementById('sample-contract').addEventListener('click', () => {
    document.getElementById('contract-text').value = SAMPLE_CONTRACT;
    renderExtract(extractContract(SAMPLE_CONTRACT));
  });
  document.getElementById('contract-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    e.target.value = '';
    const textarea = document.getElementById('contract-text');
    const isPdf = /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    if (isPdf) {
      textarea.value = 'Reading PDF…';
      try {
        const text = await extractTextFromPdf(await f.arrayBuffer());
        textarea.value = text;
        renderExtract(extractContract(text));
      } catch (err) {
        textarea.value = '';
        alert('PDF parsing failed: ' + err.message);
      }
    } else {
      const reader = new FileReader();
      reader.onload = () => {
        textarea.value = reader.result;
        renderExtract(extractContract(reader.result));
      };
      reader.readAsText(f);
    }
  });
  document.getElementById('attach-btn').addEventListener('click', attachToSub);

  document.getElementById('add-inv-btn').addEventListener('click', () => openInvModal(null));
  document.getElementById('inv-cancel').addEventListener('click', closeInvModal);
  document.getElementById('inv-form').addEventListener('submit', handleInvSubmit);
  document.getElementById('inv-modal').addEventListener('click', (e) => {
    if (e.target.id === 'inv-modal') closeInvModal();
  });
  document.getElementById('inv-filter-vendor').addEventListener('change', renderInvoices);
  document.getElementById('inv-filter-status').addEventListener('change', renderInvoices);

  document.getElementById('alert-filter').addEventListener('change', renderAlerts);
  document.getElementById('download-ics').addEventListener('click', downloadIcs);

  // Integrations: Slack
  const slackHook = document.getElementById('slack-webhook');
  const slackAuto = document.getElementById('slack-auto');
  slackHook.value = state.settings.slackWebhook || '';
  slackAuto.checked = !!state.settings.slackAuto;
  document.getElementById('slack-save').addEventListener('click', () => {
    state.settings.slackWebhook = slackHook.value.trim();
    state.settings.slackAuto = slackAuto.checked;
    save();
    const s = document.getElementById('slack-status');
    s.textContent = 'Saved.'; s.className = 'integ-status ok';
    toast('Slack settings saved.', 'success');
    renderAll();
  });
  document.getElementById('slack-test').addEventListener('click', (e) => {
    state.settings.slackWebhook = slackHook.value.trim();
    save();
    slackTest(e.currentTarget);
  });

  // Integrations: Drive
  const driveInput = document.getElementById('drive-folder');
  driveInput.value = state.settings.driveFolder || '';
  document.getElementById('drive-save').addEventListener('click', () => {
    state.settings.driveFolder = driveInput.value.trim();
    save();
    toast('Drive folder link saved.', 'success');
  });
  const drop = document.getElementById('contract-drop');
  const multi = document.getElementById('contract-multi');
  document.getElementById('contract-pick').addEventListener('click', (e) => { e.preventDefault(); multi.click(); });
  multi.addEventListener('change', (e) => { if (e.target.files.length) stageContractFiles(e.target.files); e.target.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('dragover');
    if (e.dataTransfer.files.length) stageContractFiles(e.dataTransfer.files);
  });
  document.getElementById('import-confirm').addEventListener('click', confirmImport);

  // Integrations: SSO / ERP
  document.getElementById('sso-request').addEventListener('click', () => requestEnterprise('SSO', document.getElementById('sso-status')));
  document.getElementById('erp-request').addEventListener('click', () => requestEnterprise('ERP sync', document.getElementById('erp-status')));
  document.getElementById('erp-csv').addEventListener('click', exportErpCsv);

  // Team directory
  document.getElementById('team-filter-dept').addEventListener('change', renderTeam);
  document.getElementById('team-sample').addEventListener('click', seedTeam);
  document.getElementById('team-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    e.target.value = '';
    try {
      const text = await f.text();
      const n = importEmployeesFromText(text);
      toast(`Imported ${n} employee${n === 1 ? '' : 's'}.`, 'success');
    } catch (err) {
      toast('Import failed: ' + err.message, 'error');
    }
  });
  const _hrmsReq = document.getElementById('hrms-request'); if (_hrmsReq) _hrmsReq.addEventListener('click', () => requestEnterprise('HRMS sync', document.getElementById('hrms-status')));
});


// Workspace AI processing: explicit opt-in, disabled until an owner/admin enables it.
// Kept separate from local application settings: server consent is authoritative.
document.addEventListener('DOMContentLoaded', async () => {
  const integrations = document.getElementById('integrations');
  if (!integrations) return;
  const section = document.createElement('section');
  section.setAttribute('aria-label', 'Workspace AI privacy');
  section.style.cssText = 'margin:20px 0;padding:20px;border:1px solid var(--border,#cbd5e1);border-radius:12px;background:var(--card,#fff)';
  section.innerHTML = `
    <h3 style="margin:0 0 10px">Workspace AI privacy</h3>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.6">AI features send submitted contract text or PDF files, workspace financial snapshots and questions, or company website and region details to Anthropic, a third-party AI service. Enable only if your organization approves these disclosures. Manual contract entry remains available without AI processing. <a href="https://saasspendtrack.com/trust/#ai" target="_blank" rel="noopener">See what data each AI feature sends</a>.</p>
    <p id="workspace-ai-state" role="status" aria-live="polite">Checking workspace consent…</p>
    <label style="display:flex;gap:10px;align-items:flex-start;margin:12px 0;font-size:14px"><input id="workspace-ai-optin" type="checkbox" disabled style="margin-top:3px"> <span>I am authorized to approve third-party AI processing of our workspace's submitted documents, financial data, questions and company details. I understand this setting applies to all workspace members and can be revoked.</span></label>
    <button type="button" id="workspace-ai-save" disabled>Save AI processing preference</button>
    <p style="font-size:12px;margin:10px 0 0">Only workspace owners can enable or lock AI. Administrators can revoke consent. Policy changes are recorded.</p>`;
  integrations.prepend(section);
  const status = section.querySelector('#workspace-ai-state');
  const checkbox = section.querySelector('#workspace-ai-optin');
  const save = section.querySelector('#workspace-ai-save');
  const lock = document.createElement('button');
  lock.type='button'; lock.disabled=true; lock.textContent='Lock AI processing';
  const evidence=document.createElement('a');
  evidence.href='/api/ai/evidence'; evidence.download='sst-ai-privacy-evidence.json';
  evidence.textContent='Download AI privacy evidence'; evidence.hidden=true;
  const history=document.createElement('button'); history.type='button'; history.textContent='View AI audit history'; history.hidden=true;
  const output=document.createElement('pre'); output.style.whiteSpace='pre-wrap'; output.setAttribute('aria-live','polite');
  section.append(lock,document.createTextNode(' '),evidence,document.createTextNode(' '),history,output);
  status.setAttribute('aria-live','polite');
  let current=null;
  async function refresh(){
    checkbox.disabled=save.disabled=lock.disabled=true;
    const r=await fetch('/api/ai/consent',{cache:'no-store',credentials:'same-origin'});
    if(!r.ok)throw Error('Privacy policy unavailable. AI authorization cannot be verified.');
    current=await r.json();
    checkbox.checked=!!current.enabled;
    checkbox.disabled=!(current.canEnable || (current.canManage && current.enabled));
    save.disabled=checkbox.disabled;
    lock.disabled=!current.canLock;
    lock.textContent=current.locked?'Unlock AI (remains disabled)':'Lock AI processing';
    evidence.hidden=history.hidden=!current.canManage;
    status.textContent=current.locked?'AI locked by workspace owner.':current.enabled?'AI enabled by workspace owner.':'AI disabled.';
  }
  async function change(path,body){
    checkbox.disabled=save.disabled=lock.disabled=true;
    try{
      const r=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      if(!r.ok)throw Error('Privacy policy update rejected.');
      await refresh();
    }catch(e){try{await refresh();}catch(_){} status.textContent=e.message+' Verify current policy before using AI.';}
  }
  save.addEventListener('click',()=>change('/api/ai/consent',{enabled:checkbox.checked,consentVersion:'workspace-ai-v2'}));
  lock.addEventListener('click',()=>{if(current && confirm(current.locked?'Unlock policy? AI remains disabled.':'Lock AI and revoke existing consent?'))change('/api/ai/lock',{locked:!current.locked});});
  history.addEventListener('click',async()=>{
    try{
      const r=await fetch('/api/ai/audit?days=30',{cache:'no-store',credentials:'same-origin'});
      if(!r.ok)throw Error('Audit unavailable.');
      const data=await r.json();
      output.textContent=(data.records||[]).map(x=>new Date(x.occurred_at).toISOString()+' | '+x.operation+' | '+x.outcome).join('\n') || 'No recorded gateway events in this window.';
      if(data.truncated)output.textContent+='\nMore records available through the paginated audit API.';
    }catch(e){output.textContent=e.message;}
  });
  try{await refresh();}catch(e){status.textContent=e.message;}

});
