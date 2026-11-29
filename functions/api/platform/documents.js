import { requirePlatformOwner } from '../../_shared/platform-owner.js';
import { json } from '../../_shared/util.js';

const catalog = [
  ['Marketing', 'SaaS Spend Track capabilities', 'SaaS-Spend-Track-Capabilities.pdf'],
  ['Infosec', 'Vendor evaluation guide', 'Infosec-Vendor-Evaluation-Guide.pdf'],
  ['Infosec', 'Platform architecture', 'Platform-Architecture.pdf'],
  ['Infosec', 'Technology stack', 'Technology-Stack.pdf'],
  ['Infosec', 'Defensive security assessment', 'Defensive-Security-Assessment.pdf'],
  ['RevOps', 'Workspace playbook', 'RevOps-Workspace-Playbook.pdf'],
  ['RevOps', 'Trial-ended email cadence', 'Trial-Ended-Email-Cadence.pdf'],
  ['Finance', 'Workspace playbook', 'Finance-Workspace-Playbook.pdf'],
  ['Product and operations', 'User acceptance test', 'User-Acceptance-Test.pdf'],
  ['Product and operations', 'Customer readiness review', 'SaaS-Spend-Track-Customer-Readiness-Review.pdf'],
  ['Product and operations', 'Contract ingestion accuracy review', 'Contract-Ingestion-Accuracy-Review.pdf'],
  ['Product and operations', 'Score logic workbook', 'SaaS-Spend-Track-Score-Logic.xlsx'],
];
const prefix = 'owner-documents/';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function onRequestGet({ request, env }) {
  const gate = await requirePlatformOwner(request, env);
  if (gate.response) return gate.response;
  const file = new URL(request.url).searchParams.get('file');
  const bucket = env.OWNER_DOCUMENTS;
  try {
    if (file !== null) {
      if (!catalog.some(item => item[2] === file)) return json({ error: 'document_not_found' }, 404, headers);
      if (!bucket) return json({ error: 'document_storage_unavailable' }, 503, headers);
      const object = await bucket.get(prefix + file);
      if (!object) return json({ error: 'document_not_found' }, 404, headers);
      return new Response(object.body, {
        headers: {
          ...headers,
          'Content-Type': file.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${file}"`,
          'X-Content-Type-Options': 'nosniff',
          'X-Robots-Tag': 'noindex, nofollow',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      });
    }

    const files = bucket ? await Promise.all(catalog.map(([, , name]) => bucket.head(prefix + name))) : [];
    return json({
      storageAvailable: Boolean(bucket),
      documents: catalog.map(([category, title, name], index) => ({
        category, title, name, available: Boolean(files[index]),
      })),
    }, 200, headers);
  } catch (_) {
    return json({ error: 'document_storage_unavailable' }, 503, headers);
  }
}
