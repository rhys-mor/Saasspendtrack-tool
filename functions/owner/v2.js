import { requirePlatformOwner } from '../_shared/platform-owner.js';

const preview = 'https://saasspendtrack-owner-v2.pages.dev';
const privateHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function onRequestGet({ request, env }) {
  const gate = await requirePlatformOwner(request, env);
  if (gate.response?.status === 401) return new Response(null, {
    status: 302, headers: { ...privateHeaders, Location: '/?mode=login' },
  });
  if (gate.response) return gate.response;

  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>V2 demo | SaaS Spend Track</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; --text: #142820; --muted: #405b50; --bg: #f3f7f4; --card: #fff; --line: #ccd9d2; --accent: #0b633f; }
  @media (prefers-color-scheme: dark) {
    :root { --text: #e5f3eb; --muted: #b0c6ba; --bg: #101915; --card: #182620; --line: #365347; --accent: #99e4b7; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.55 system-ui, sans-serif; }
  main { max-width: 900px; margin: auto; padding: clamp(20px,5vw,54px); }
  h1 { margin: 24px 0 4px; font-size: clamp(28px,6vw,44px); letter-spacing: -.035em; }
  h2 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0 0 14px; color: var(--muted); }
  a { color: var(--accent); font-weight: 600; text-underline-offset: 3px; }
  a:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
  .modules { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,255px),1fr)); gap: 14px; margin-top: 28px; }
  section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 20px; }
</style>
</head>
<body>
<main>
  <a href="/">Back to SaaS Spend Track</a>
  <h1>V2 demo</h1>
  <p>Review the latest deployment of the owner preview using synthetic workspace data.</p>
  <p><a href="${preview}/">Open preview workspace</a> to sign in or explore the full workspace.</p>
  <div class="modules">
    <section aria-labelledby="financial-title">
      <h2 id="financial-title">Financial Intelligence</h2>
      <p>Review financial evidence, historical spend per employee, and trends by currency.</p>
      <a href="${preview}/financial-intelligence.html">Open Financial Intelligence</a>
    </section>
    <section aria-labelledby="renewal-title">
      <h2 id="renewal-title">AI Decision Analytics</h2>
      <p>Review renewal recommendations, customer decisions, and challenge history.</p>
      <a href="${preview}/renewal-ai-analytics.html">Open AI Decision Analytics</a>
    </section>
  </div>
</main>
</body>
</html>`, {
    headers: {
      ...privateHeaders,
      'Content-Type': 'text/html; charset=utf-8',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    },
  });
}
