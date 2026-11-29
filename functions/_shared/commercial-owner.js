import { getAccountContext, json } from './util.js';
import { requirePlatformOwner } from './platform-owner.js';

export async function requireCommercialOwner(request, env) {
  const headers = { 'Cache-Control': 'private, no-store' };
  if (env.OWNER_COMMERCIAL_CATALOGUE_ENABLED !== 'true') {
    return { response: json({ error: 'not_found' }, 404, headers) };
  }
  const auth = await requirePlatformOwner(request, env);
  if (auth.response) return auth;
  const context = await getAccountContext(env, auth.user);
  if (!context || context.membership.role !== 'owner' || context.ownerEmail !== auth.user.email.trim().toLowerCase()) {
    return { response: json({ error: 'owner_workspace_required' }, 403, headers) };
  }
  return { membership: context.membership };
}
