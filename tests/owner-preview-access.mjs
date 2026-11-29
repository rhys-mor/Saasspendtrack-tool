import assert from 'node:assert/strict';
import { onRequest } from '../functions/_middleware.js';
import { sessionStorageId } from '../functions/_shared/session-token.js';

const origin = 'https://saasspendtrack-owner-v2.pages.dev';
const issuer = 'https://preview-team.cloudflareaccess.com';
const audience = '1'.repeat(64);
const owner = 'owner@example.invalid';
const other = 'other@example.invalid';
const pages = ['/financial-intelligence.html', '/financial-intelligence',
  '/renewal-ai-analytics.html', '/renewal-ai-analytics'];
const apis = ['/api/financial/capabilities', '/api/renewals/ai-analytics-capabilities'];
const expires = Math.floor(Date.now() / 1000) + 600;
const rsa = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const keys = await crypto.subtle.generateKey({
  ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
}, true, ['sign', 'verify']);
const jwk = { ...await crypto.subtle.exportKey('jwk', keys.publicKey),
  kid: 'key-1', alg: 'RS256', use: 'sig' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function jwt(overrides = {}, header = {}) {
  const input = encode({ alg: 'RS256', kid: 'key-1', ...header }) + '.' +
    encode({ iss: issuer, aud: [audience], email: owner, exp: expires, ...overrides });
  const signature = await crypto.subtle.sign(rsa, keys.privateKey, Buffer.from(input));
  return input + '.' + Buffer.from(signature).toString('base64url');
}

const sessions = new Map();
const users = new Map([[other, { email: other }]]);
const env = {
  V2_OWNER_PREVIEW_ENABLED: 'true', PLATFORM_OWNER_EMAIL: owner,
  V2_ACCESS_TEAM_DOMAIN: issuer, V2_ACCESS_AUD: audience,
  DB: {
    prepare(sql) { return { bind(...args) { return { sql, args, async first() {
      if (sql.startsWith('SELECT * FROM sessions')) {
        const session = sessions.get(args[0]);
        return session?.expiresAt > args[1] ? session : null;
      }
      if (sql.startsWith('SELECT * FROM users')) return users.get(args[0]) ?? null;
      assert.fail(sql);
    } }; } }; },
    async batch([user, session]) {
      assert.match(user.sql, /INSERT OR IGNORE INTO users/);
      assert.match(session.sql, /INSERT INTO sessions/);
      const [id, email, created, expiresAt] = session.args;
      assert.equal(email, owner);
      assert.equal(expiresAt, expires * 1000);
      assert.ok(created < expiresAt);
      if (!users.has(email)) users.set(email, { email });
      sessions.set(id, { email, expiresAt });
      return [{ success: true }, { success: true }];
    },
  },
};
let keyServiceDown = false;
let keyCalls = 0;
globalThis.fetch = async (url, options) => {
  keyCalls++;
  assert.equal(url, issuer + '/cdn-cgi/access/certs');
  assert.equal(options.redirect, 'error');
  return keyServiceDown ? new Response(null, { status: 503 }) : Response.json({ keys: [jwk] });
};

function call(path, { jwt: token, cookie, base = origin, config = env, method = 'GET' } = {}) {
  const headers = { 'Cf-Access-Authenticated-User-Email': owner };
  if (token) headers['Cf-Access-Jwt-Assertion'] = token;
  if (cookie) headers.Cookie = cookie;
  const request = new Request(base + path, { headers, method });
  return onRequest({ request, env: config, next: async () => new Response(path) });
}

const valid = await jwt();
let ownerCookie;
for (const path of pages) {
  const response = await call(path + '?returnTo=https://example.invalid/', { jwt: valid });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Location'), null);
  assert.equal(await response.text(), path + '?returnTo=https://example.invalid/');
  assert.match(response.headers.get('Cache-Control'), /private, no-store/);
  const cookie = response.headers.get('Set-Cookie');
  assert.match(cookie, /^sst_session=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/);
  assert.ok(Number(cookie.split('Max-Age=')[1]) <= expires - Math.floor(Date.now() / 1000));
  ownerCookie = cookie.split(';')[0];
  const stored = sessions.get(await sessionStorageId(ownerCookie.split('=')[1]));
  assert.equal(stored.expiresAt, expires * 1000);
  assert.equal((await call(path, { cookie: ownerCookie })).headers.get('Set-Cookie'), null);
}

const deniedTokens = [
  undefined, 'malformed', valid.replace(/\.[^.]+$/, '.AAAA'),
  await jwt({ email: other }), await jwt({ aud: ['2'.repeat(64)] }),
  await jwt({ iss: 'https://other.cloudflareaccess.com' }),
  await jwt({ exp: undefined }), await jwt({ exp: Math.floor(Date.now() / 1000) }),
  await jwt({ nbf: expires }), await jwt({}, { alg: 'HS256' }),
  await jwt({}, { kid: 'unknown' }),
];
const sessionCount = sessions.size;
for (const path of pages) {
  for (const token of deniedTokens) {
    const response = await call(path, { jwt: token });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(response.headers.get('Location'), null);
    assert.match(await response.text(), /Owner preview access denied/);
  }
  for (const flag of ['V2_ACCESS_TEAM_DOMAIN', 'V2_ACCESS_AUD', 'PLATFORM_OWNER_EMAIL']) {
    assert.equal((await call(path, { jwt: valid, config: { ...env, [flag]: undefined } })).status, 403);
  }
}
keyServiceDown = true;
assert.equal((await call(pages[0], { jwt: valid })).status, 403);
keyServiceDown = false;
assert.equal(sessions.size, sessionCount);

const otherToken = 'b'.repeat(64);
sessions.set(await sessionStorageId(otherToken), { email: other, expiresAt: expires * 1000 });
const otherCookie = 'sst_session=' + otherToken;
const before = keyCalls;
for (const path of [...apis, '/financial-intelligence.js']) {
  assert.equal((await call(path, { jwt: valid })).status, 401);
  assert.equal((await call(path, { cookie: otherCookie, jwt: valid })).status, 403);
  assert.equal((await call(path, { cookie: ownerCookie })).status, 200);
}
for (const path of pages) {
  assert.equal((await call(path, { cookie: otherCookie, jwt: valid })).status, 403);
  assert.equal((await call(path, { jwt: valid, method: 'POST' })).status, 401);
}
assert.equal((await call(apis[0], { cookie: ownerCookie, method: 'POST' })).status, 403);
for (const base of ['https://app.saasspendtrack.com', 'https://saasspendtrack-preview-us.pages.dev',
  'https://hash.saasspendtrack-owner-v2.pages.dev']) {
  for (const path of [...apis, ...pages]) assert.equal((await call(path, { jwt: valid, base })).status, 404);
  assert.equal((await call('/api/auth/request', { base })).status, 200);
}
assert.equal((await call(pages[0], { jwt: valid, config: { ...env, V2_OWNER_PREVIEW_ENABLED: 'false' } })).status, 404);
assert.equal((await call('/?v2=https://example.invalid', { jwt: valid })).headers.get('Set-Cookie'), null);
assert.equal(keyCalls, before);

sessions.get(await sessionStorageId(ownerCookie.split('=')[1])).expiresAt = Date.now() - 1;
assert.equal((await call(apis[0], { cookie: ownerCookie })).status, 401);
console.log('PASS: Access-backed owner preview sessions, selected deep links, JWT denials and API isolation');
