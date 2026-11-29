import { requirePlatformOwner } from './_shared/platform-owner.js';

const OWNER_PREVIEW_HOST = 'saasspendtrack-owner-v2.pages.dev';
const V2_PAGES = new Set([
  '/financial-intelligence',
  '/financial-intelligence.html',
  '/renewal-ai-analytics',
  '/renewal-ai-analytics.html',
]);
const V2_PATH = /^\/(?:financial-[a-z-]+(?:\.(?:html|css|js))?|renewal-ai-[a-z-]+(?:\.(?:html|css|js))?|api\/(?:financial|decisions|technology-graph)(?:\/.*)?|api\/renewals\/ai-[a-z0-9-]+)\/?$/;

// Enforce same-origin browser mutations across the API surface.
const SERVER_TO_SERVER = new Set([
  '/api/razorpay/webhook',
  '/api/rb2b/ingest',
  '/api/cron/payment-notifications',
]);
export async function onRequest({ request, env, next }) {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith('/api/') && ['POST','PUT','PATCH','DELETE'].includes(method) && !SERVER_TO_SERVER.has(path)) {
    const origin = request.headers.get('Origin');
    if (!origin || origin !== new URL(request.url).origin) {
      return new Response(JSON.stringify({ error: 'invalid_origin' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Vary': 'Origin' },
      });
    }
  }
  if (!V2_PATH.test(path)) return next();
  if (env.V2_OWNER_PREVIEW_ENABLED !== 'true' || url.hostname !== OWNER_PREVIEW_HOST) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const gate = await requirePlatformOwner(request, env);
  if (gate.response?.status === 401 && (method === 'GET' || method === 'HEAD')
      && V2_PAGES.has(path.replace(/\/$/, ''))) {
    return new Response(null, {
      status: 302,
      headers: { Location: '/?mode=login', 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
    });
  }
  if (gate.response) return gate.response;

  const response = await next();
  const privateResponse = new Response(response.body, response);
  privateResponse.headers.set('Cache-Control', 'private, no-store, max-age=0');
  privateResponse.headers.append('Vary', 'Cookie');
  return privateResponse;
}
