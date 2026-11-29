const ownerPreviewOrigin = 'https://saasspendtrack-owner-v2.pages.dev';
const pages = Object.freeze({
  financial: '/financial-intelligence.html',
  decisions: '/renewal-ai-analytics.html',
});

export function isOwnerPreview(request, env) {
  return env.V2_OWNER_PREVIEW_ENABLED === 'true' && new URL(request.url).origin === ownerPreviewOrigin;
}

export function ownerPreviewPage(section) {
  return typeof section === 'string' && Object.hasOwn(pages, section) ? pages[section] : null;
}

export function ownerPreviewSection(path) {
  const page = path.replace(/\/$/, '').replace(/\.html$/, '');
  return Object.keys(pages).find(section => pages[section] === page + '.html') ?? null;
}
