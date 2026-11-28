import { providerConfig } from '../../../_shared/oauth.js';
import { getAccountContext, getUserFromSession, json } from '../../../_shared/util.js';

export async function onRequestGet({request, env}) {
  if (env.OAUTH_ENABLED !== 'true') return json({connections: []});
  const user = await getUserFromSession(request, env);
  if (!user) return json({error: 'sign_in_required'}, 401);
  if (!await getAccountContext(env, user)) return json({error: 'workspace_unavailable'}, 403);
  const providers = ['google', 'microsoft'].filter(provider => providerConfig(env, provider));
  if (!providers.length) return json({connections: []});

  const {results} = await env.DB.prepare('SELECT DISTINCT provider FROM oauth_identities WHERE email=?')
    .bind(user.email).all();
  const linked = new Set(results.map(row => row.provider));
  return json({connections: providers.map(provider => ({provider, connected: linked.has(provider)}))});
}
