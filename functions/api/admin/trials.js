import { DAY, json, now, normalizeEmail } from '../../_shared/util.js';
import { requirePlatformOwner } from '../../_shared/platform-owner.js';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const pageSize = 25;
const eventLabels = {
  subscription_saved: 'Subscription changes saved',
  contract_uploaded: 'Workspace saves with new contract evidence',
  extraction_completed: 'Server contract extractions completed',
  renewal_reviewed: 'Renewal guides generated',
  ai_completed: 'Ask Track requests completed',
  invite_accepted: 'Invitations accepted',
};
const productEvents = Object.keys(eventLabels).filter(name => name !== 'invite_accepted');
const productEventSQL = productEvents.map(() => '?').join(', ');

// Owner accounts use the same billing identity as the workspace. Keep signups
// awaiting provisioning visible, while excluding users attached as teammates.
const cohortSQL = `
  FROM users u
  LEFT JOIN accounts a ON a.owner_email=u.email
  LEFT JOIN memberships m ON m.email=u.email
  LEFT JOIN billing ON billing.customer_email=u.email
  WHERE (a.id IS NOT NULL OR (m.email IS NULL AND NOT EXISTS (
    SELECT 1 FROM invites i WHERE i.email=u.email AND i.used=1
  )))
  AND u.status IN ('trial','expired','active')
  AND u.email NOT IN (SELECT value FROM json_each(?2))
`;
const customersSQL = `WITH billing AS (
  SELECT customer_email, MIN(recorded_at) AS first_payment, MAX(entitlement_until) AS paid_until
  FROM payment_ledger GROUP BY customer_email
), customers AS (
  SELECT u.email, u.created_at AS started_at, u.trial_ends_at, u.paid_at, u.plan,
    u.last_login_at, a.id AS workspace_id, a.name AS workspace_name, billing.paid_until,
    coalesce(billing.first_payment, CASE WHEN u.amount_paid>0 AND u.currency IS NOT NULL THEN u.paid_at END) AS paid_since,
    CASE WHEN billing.first_payment IS NOT NULL THEN 'ledger'
      WHEN u.amount_paid>0 AND u.currency IS NOT NULL AND u.paid_at IS NOT NULL THEN 'legacy' END AS billing_source,
    CASE WHEN u.status='active' AND billing.paid_until<=?1 THEN 'paid_ended'
      WHEN u.status='active' AND (billing.first_payment IS NOT NULL OR
        (u.amount_paid>0 AND u.currency IS NOT NULL AND u.paid_at IS NOT NULL)) THEN 'paid'
      WHEN u.status='active' THEN 'access_only'
      WHEN u.status='trial' AND u.trial_ends_at>?1 THEN 'active'
      ELSE 'expired' END AS status
  ${cohortSQL}
)`;
const dayWindows = [7, 30, 90];

async function windowActivity(db, accountId, start, end, collecting) {
  if (end <= start) return null;
  const [counts, engagement] = await db.batch([
    db.prepare(`SELECT event_name, COUNT(*) AS actions, COUNT(DISTINCT actor_key) AS actors
      FROM usage_events WHERE account_id=? AND occurred_at>=? AND occurred_at<?
      GROUP BY event_name`).bind(accountId, start, end),
    db.prepare(`SELECT COUNT(DISTINCT actor_key) AS active_actors, MAX(occurred_at) AS last_action
      FROM usage_events WHERE account_id=? AND occurred_at>=? AND occurred_at<?
      AND event_name IN (${productEventSQL})`).bind(accountId, start, end, ...productEvents),
  ]);
  if (!collecting && !counts.results.length) return null;
  const byName = new Map(counts.results.map(row => [row.event_name, row]));
  return {
    start, end, collecting, ...engagement.results[0],
    features: Object.entries(eventLabels).map(([name, label]) => ({
      label, actions: byName.get(name)?.actions || 0, actors: byName.get(name)?.actors || 0,
    })),
  };
}

function inventory(snapshot) {
  if (typeof snapshot !== 'string') return null;
  let data;
  try { data = JSON.parse(snapshot); } catch { return null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const saved = (rows) => Array.isArray(rows)
    ? rows.filter(record => record && typeof record === 'object' && record.fromPreset !== true) : [];
  const subscriptions = saved(data.subscriptions);
  const hasEvidence = s => Boolean(s.hasPdf || s.msaUploaded || s.contract?.sourceHash);
  const withEvidence = subscriptions.filter(hasEvidence);
  return {
    subscriptions: subscriptions.length,
    subscriptionsWithContractTerms: subscriptions.filter(s => s.contract).length,
    subscriptionsWithContractEvidence: withEvidence.length,
    subscriptionsWithOcr: withEvidence.filter(s => s.contract?.ocrUsed).length,
    activeSubscriptionsMissingEvidence: subscriptions.filter(s => s.active !== false && !hasEvidence(s)).length,
    invoices: saved(data.invoices).length,
    directoryEntries: saved(data.employees).length,
  };
}

export async function onRequestGet({ request, env }) {
  const gate = await requirePlatformOwner(request, env);
  if (gate.response) return gate.response;

  const params = new URL(request.url).searchParams;
  const time = now();
  const excluded = JSON.stringify([...new Set([
    gate.user.email, ...String(env.ADMIN_EMAILS || '').split(',').map(normalizeEmail).filter(Boolean),
  ])]);
  const email = params.get('signup');
  const status = params.get('status') || 'all';
  const days = Number(params.get('days') || 30);
  const pageParam = params.get('page') || '1';
  const page = Number(pageParam);
  const search = (params.get('q') || '').trim().toLowerCase();
  if (!['all', 'active', 'expired', 'paid', 'paid_ended', 'access_only', 'renewal_due'].includes(status) || !dayWindows.includes(days) || !/^[1-9]\d*$/.test(pageParam)
      || !Number.isSafeInteger(page * pageSize) || search.length > 160 || (email !== null && !normalizeEmail(email))) {
    return json({ error: 'invalid_filter' }, 400, headers);
  }

  const db = env.DB;
  try {
    if (email !== null) {
      const trial = await db.prepare(`${customersSQL} SELECT * FROM customers WHERE email=?3`)
        .bind(time, excluded, normalizeEmail(email)).first();
      if (!trial) return json({ error: 'trial_not_found' }, 404, headers);

      const snapshot = await db.prepare('SELECT data, updated_at FROM app_data WHERE email=?').bind(trial.email).first();
      const trialEnd = Math.min(time + 1, trial.trial_ends_at, trial.paid_since ?? trial.paid_at ?? Infinity);
      const detail = {
        trial, trialEnd, inventory: inventory(snapshot?.data), savedAt: snapshot?.updated_at ?? null,
        members: [], invitations: [], activity: null, paidActivity: null, accessActivity: null, billing: [],
      };
      if (trial.billing_source === 'ledger') {
        const { results } = await db.prepare(`SELECT tier, amount, currency, recorded_at, entitlement_until
          FROM payment_ledger WHERE customer_email=? ORDER BY recorded_at DESC, payment_id DESC`).bind(trial.email).all();
        detail.billing = results;
      } else if (trial.billing_source === 'legacy') {
        const payment = await db.prepare('SELECT amount_paid AS amount, currency, paid_at AS recorded_at FROM users WHERE email=?')
          .bind(trial.email).first();
        if (payment) detail.billing = [payment];
      }
      if (!trial.workspace_id) return json(detail, 200, headers);

      const accountId = trial.workspace_id;
      const [members, invitations] = await db.batch([
        db.prepare(`SELECT m.email, m.role, m.status, m.created_at, u.last_login_at
          FROM memberships m LEFT JOIN users u ON u.email=m.email
          WHERE m.account_id=? ORDER BY m.role, m.email`).bind(accountId),
        db.prepare(`SELECT email, role, created_at, expires_at, used FROM invites
          WHERE account_id=? ORDER BY created_at DESC`).bind(accountId),
      ]);
      detail.members = members.results;
      detail.invitations = invitations.results.map(({ used, ...row }) => ({
        ...row, status: used ? 'accepted' : row.expires_at > time ? 'pending' : 'expired',
      }));

      // A missing secret or table must remain distinguishable from zero activity.
      const collecting = Boolean(env.USAGE_HMAC_SECRET);
      const windows = [windowActivity(db, accountId, trial.started_at, trialEnd, collecting)];
      if (trial.paid_since != null) {
        windows.push(windowActivity(db, accountId, Math.max(trial.paid_since, time - days * DAY),
          Math.min(time + 1, trial.paid_until ?? Infinity), collecting));
      }
      if (trial.status === 'access_only') {
        windows.push(windowActivity(db, accountId, Math.max(trial.started_at, time - days * DAY), time + 1, collecting));
      }
      const [trialUsage, recentUsage] = await Promise.allSettled(windows);
      detail.activity = trialUsage.status === 'fulfilled' ? trialUsage.value : null;
      if (recentUsage?.status === 'fulfilled') {
        if (trial.status === 'access_only') detail.accessActivity = recentUsage.value;
        else detail.paidActivity = recentUsage.value;
      }
      return json(detail, 200, headers);
    }

    const [totalRows, records, money, conversion, provisioned, renewals, pipeline] = await db.batch([
      db.prepare(`${customersSQL} SELECT status, COUNT(*) AS count FROM customers GROUP BY status`).bind(time, excluded),
      db.prepare(`${customersSQL}, filtered AS (SELECT * FROM customers WHERE (?3='all' OR status=?3
          OR (?3='renewal_due' AND status='paid' AND paid_until<=?7))
          AND (instr(lower(email),?4)>0 OR instr(lower(coalesce(workspace_name,'')),?4)>0))
        SELECT *, (SELECT COUNT(*) FROM filtered) AS matched,
          (SELECT COUNT(*) FROM memberships WHERE account_id=workspace_id AND status='active') AS provisioned
        FROM filtered ORDER BY started_at DESC, email ASC LIMIT ?5 OFFSET ?6`)
        .bind(time, excluded, status, search, pageSize, (page - 1) * pageSize, time + 30 * DAY),
      db.prepare(`${customersSQL}
        SELECT p.currency, COUNT(*) AS payments, SUM(p.amount) AS total,
          SUM(CASE WHEN p.recorded_at>=?3 THEN p.amount ELSE 0 END) AS recent
        FROM payment_ledger p JOIN (SELECT DISTINCT email FROM customers) c ON c.email=p.customer_email
        GROUP BY p.currency ORDER BY p.currency`).bind(time, excluded, time - days * DAY),
      db.prepare(`${customersSQL}
        SELECT count(*) AS decided, coalesce(sum(paid_since IS NOT NULL),0) AS paid
        FROM customers WHERE trial_ends_at>started_at AND (status='expired' OR paid_since IS NOT NULL)`).bind(time, excluded),
      db.prepare(`${customersSQL}
        SELECT COUNT(*) AS count FROM memberships m
        JOIN customers c ON c.workspace_id=m.account_id WHERE m.status='active'`).bind(time, excluded),
      db.prepare(`${customersSQL}
        SELECT COUNT(*) AS count FROM customers WHERE status='paid' AND paid_until<=?3`).bind(time, excluded, time + 30 * DAY),
      db.prepare(`${customersSQL}
        SELECT coalesce(sum(started_at>=?3),0) AS new_accounts,
          coalesce(sum(status='active' AND trial_ends_at<=?4),0) AS trials_ending,
          coalesce(sum(status='active' AND last_login_at IS NULL),0) AS trials_without_sign_in
        FROM customers`).bind(time, excluded, time - days * DAY, time + 3 * DAY),
    ]);
    const totals = { active: 0, expired: 0, paid: 0, paid_ended: 0, access_only: 0 };
    for (const row of totalRows.results) totals[row.status] = row.count;
    const matched = records.results[0]?.matched;
    const workspaceIds = records.results.map(row => row.workspace_id).filter(Boolean);
    const lastActions = new Map();
    let paidEngagement = null;
    try {
      const [rows, active] = await db.batch([
        db.prepare(`${customersSQL} SELECT c.workspace_id,
          MAX(e.occurred_at) AS last_action,
          MAX(CASE WHEN e.occurred_at<min(?1+1,c.trial_ends_at,coalesce(c.paid_since,c.paid_at,?1+1))
            THEN e.occurred_at END) AS last_trial_action
          FROM customers c JOIN json_each(?3) ids ON ids.value=c.workspace_id
          JOIN usage_events e ON e.account_id=c.workspace_id
          WHERE e.occurred_at>=c.started_at AND e.occurred_at<=?1
            AND e.event_name IN (${productEventSQL}) GROUP BY c.workspace_id`)
          .bind(time, excluded, JSON.stringify(workspaceIds), ...productEvents),
        db.prepare(`${customersSQL} SELECT COUNT(DISTINCT c.workspace_id) AS workspaces,
          COUNT(DISTINCT e.actor_key) AS actors FROM customers c JOIN usage_events e ON e.account_id=c.workspace_id
          WHERE c.status='paid' AND e.occurred_at>=max(c.paid_since,?3) AND e.occurred_at<=?1
            AND e.event_name IN (${productEventSQL})`).bind(time, excluded, time - days * DAY, ...productEvents),
      ]);
      for (const row of rows.results) lastActions.set(row.workspace_id, row);
      const summary = active.results[0];
      if (env.USAGE_HMAC_SECRET || summary.workspaces) paidEngagement = summary;
    } catch (_) { /* Preserve account and billing metrics when telemetry is unavailable. */ }
    return json({ totals, page, pageSize, days, matched: matched ?? (page === 1 ? 0 : null),
      overview: { paymentsByCurrency: money.results, conversion: conversion.results[0],
        provisioned: provisioned.results[0].count, renewalsDue: renewals.results[0].count, pipeline: pipeline.results[0], paidEngagement },
      trials: records.results.map(({ matched, ...row }) => ({
        ...row, last_recorded_trial_action: lastActions.get(row.workspace_id)?.last_trial_action ?? null,
        last_recorded_action: lastActions.get(row.workspace_id)?.last_action ?? null,
      })) }, 200, headers);
  } catch (_) {
    return json({ error: 'trial_dashboard_unavailable' }, 503, headers);
  }
}
