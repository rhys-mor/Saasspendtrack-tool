import { isPlatformOwner } from './platform-owner.js';
import { sessionStorageId } from './session-token.js';
import { normalizeEmail, randomToken, sessionCookie } from './util.js';

const rsa = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

function decode(segment) {
  return Uint8Array.from(atob(segment.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
}

function claims(segment) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(segment)));
}

async function verifyOwnerAccess(request, env) {
  const issuer = env.V2_ACCESS_TEAM_DOMAIN;
  const audience = env.V2_ACCESS_AUD;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer ?? '') ||
      !/^[a-f0-9]{64}$/.test(audience ?? '') || !token || token.length > 8192 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;

  const [header, payload, signature] = token.split('.');
  const { alg, kid, crit } = claims(header);
  if (crit !== undefined || alg !== 'RS256' || typeof kid !== 'string' || !kid) return null;

  const response = await fetch(issuer + '/cdn-cgi/access/certs', {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const { keys } = await response.json();
  const jwk = keys.find(key => key.kid === kid && key.kty === 'RSA' &&
    key.alg === 'RS256' && key.use === 'sig');
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, rsa, false, ['verify']);
  if (!await crypto.subtle.verify(rsa, key, decode(signature),
    new TextEncoder().encode(header + '.' + payload))) return null;

  const identity = claims(payload);
  const now = Math.floor(Date.now() / 1000);
  if (identity.iss !== issuer || !Array.isArray(identity.aud) || !identity.aud.includes(audience) ||
      !Number.isSafeInteger(identity.exp) || identity.exp <= now ||
      (identity.nbf !== undefined && (!Number.isSafeInteger(identity.nbf) || identity.nbf > now)) ||
      typeof identity.email !== 'string' || !isPlatformOwner(env, identity)) return null;
  return { email: normalizeEmail(identity.email), exp: identity.exp };
}

export async function establishOwnerPreviewSession(request, env) {
  const identity = await verifyOwnerAccess(request, env);
  if (!identity) return null;

  const token = randomToken(32);
  const id = await sessionStorageId(token);
  const expiresAt = identity.exp * 1000;
  const now = Date.now();
  if (!Number.isSafeInteger(expiresAt) || expiresAt - now < 1000) return null;

  // The owner can sign in on a fresh preview database. Existing users and
  // workspace data are preserved, and this flow never runs email hooks.
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO users (email, created_at, trial_ends_at, status) VALUES (?, ?, ?, 'active')")
      .bind(identity.email, now, now),
    env.DB.prepare('INSERT INTO sessions (id, email, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(id, identity.email, now, expiresAt),
  ]);
  const remaining = Math.floor((expiresAt - Date.now()) / 1000);
  return remaining > 0 ? sessionCookie(token, remaining) : null;
}
