import { json, now, normalizeEmail } from '../../_shared/util.js';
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
  WHERE (a.id IS NOT NULL OR (m.email IS NULL AND NOT EXISTS (
    SELECT 1 FROM invites i WHERE i.email=u.email AND i.used=1
  )))
  AND u.status IN ('trial','expired','active')
  AND u.email NOT IN (SELECT value FROM json_each(?))
`;
const stateSQL = "CASE WHEN u.status='active' THEN 'converted' WHEN u.status='trial' AND u.trial_ends_at>? THEN 'active' ELSE 'expired' END";
const trialColumns = `u.email, u.created_at AS started_at, u.trial_ends_at, u.paid_at,
  u.last_login_at, a.id AS workspace_id, a.name AS workspace_name, ${stateSQL} AS status`;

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
  const pageParam = params.get('page') || '1';
  const page = Number(pageParam);
  const search = (params.get('q') || '').trim().toLowerCase();
  if (!['all', 'active', 'expired', 'converted'].includes(status) || !/^[1-9]\d*$/.test(pageParam)
      || !Number.isSafeInteger(page * pageSize) || search.length > 160 || (email !== null && !normalizeEmail(email))) {
    return json({ error: 'invalid_filter' }, 400, headers);
  }

  const db = env.DB;
  try {
    if (email !== null) {
      const trial = await db.prepare(`SELECT ${trialColumns} ${cohortSQL} AND u.email=?`)
        .bind(time, excluded, normalizeEmail(email)).first();
      if (!trial) return json({ error: 'trial_not_found' }, 404, headers);

      const snapshot = await db.prepare('SELECT data, updated_at FROM app_data WHERE email=?').bind(trial.email).first();
      const trialEnd = Math.min(time + 1, trial.trial_ends_at, trial.paid_at ?? Infinity);
      const detail = {
        trial, trialEnd, inventory: inventory(snapshot?.data), savedAt: snapshot?.updated_at ?? null,
        members: [], invitations: [], activity: null,
      };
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
      try {
        const [counts, engagement] = await db.batch([
          db.prepare(`SELECT event_name, COUNT(*) AS actions, COUNT(DISTINCT actor_key) AS actors
            FROM usage_events WHERE account_id=? AND occurred_at>=? AND occurred_at<?
            GROUP BY event_name`).bind(accountId, trial.started_at, trialEnd),
          db.prepare(`SELECT COUNT(DISTINCT actor_key) AS active_actors, MAX(occurred_at) AS last_action
            FROM usage_events WHERE account_id=? AND occurred_at>=? AND occurred_at<?
            AND event_name IN (${productEventSQL})`).bind(accountId, trial.started_at, trialEnd, ...productEvents),
        ]);
        if (env.USAGE_HMAC_SECRET || counts.results.length) {
          const byName = new Map(counts.results.map(row => [row.event_name, row]));
          detail.activity = {
            collecting: Boolean(env.USAGE_HMAC_SECRET),
            ...engagement.results[0],
            features: Object.entries(eventLabels).map(([name, label]) => ({
              label, actions: byName.get(name)?.actions || 0, actors: byName.get(name)?.actors || 0,
            })),
          };
        }
      } catch (_) { /* Preserve roster and inventory when analytics is unavailable. */ }
      return json(detail, 200, headers);
    }

    const [totalRows, records] = await db.batch([
      db.prepare(`SELECT status, COUNT(*) AS count FROM
        (SELECT ${stateSQL} AS status ${cohortSQL}) GROUP BY status`).bind(time, excluded),
      db.prepare(`WITH trials AS (SELECT ${trialColumns} ${cohortSQL}),
        filtered AS (SELECT * FROM trials WHERE (?='all' OR status=?)
          AND (instr(lower(email),?)>0 OR instr(lower(coalesce(workspace_name,'')),?)>0))
        SELECT *, (SELECT COUNT(*) FROM filtered) AS matched,
          (SELECT COUNT(*) FROM memberships WHERE account_id=workspace_id AND status='active') AS provisioned
        FROM filtered ORDER BY started_at DESC, email ASC LIMIT ? OFFSET ?`)
        .bind(time, excluded, status, status, search, search, pageSize, (page - 1) * pageSize),
    ]);
    const totals = { active: 0, expired: 0, converted: 0 };
    for (const row of totalRows.results) totals[row.status] = row.count;
    const matched = records.results[0]?.matched;
    const workspaceIds = records.results.map(row => row.workspace_id).filter(Boolean);
    const lastActions = new Map();
    if (workspaceIds.length) {
      try {
        const rows = await db.prepare(`SELECT e.account_id, MAX(e.occurred_at) AS last_action
          FROM json_each(?) ids JOIN accounts a ON a.id=ids.value
          JOIN users u ON a.owner_email=u.email JOIN usage_events e ON e.account_id=a.id
          WHERE e.occurred_at>=u.created_at AND e.occurred_at<min(?,u.trial_ends_at,coalesce(u.paid_at,?))
          AND e.event_name IN (${productEventSQL}) GROUP BY e.account_id`)
          .bind(JSON.stringify(workspaceIds), time + 1, time + 1, ...productEvents).all();
        for (const row of rows.results) lastActions.set(row.account_id, row.last_action);
      } catch (_) { /* Individual non-activity data remains available. */ }
    }
    return json({ totals, page, pageSize, matched: matched ?? (page === 1 ? 0 : null),
      trials: records.results.map(({ matched, ...row }) => ({
        ...row, last_recorded_trial_action: lastActions.get(row.workspace_id) ?? null,
      })) }, 200, headers);
  } catch (_) {
    return json({ error: 'trial_dashboard_unavailable' }, 503, headers);
  }
}
