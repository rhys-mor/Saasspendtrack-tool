# V2 owner preview

Build with `node scripts/build-preview-us.mjs --owner-v2` and package Pages Functions from the same commit. The default static build excludes these assets.

Use the dedicated Cloudflare Pages project `saasspendtrack-owner-v2`. Keep Cloudflare Access owner-only and use the stable hostname. The middleware requires a signed-in platform owner for V2 pages, assets, and APIs. Existing workspace authorization still applies.

Bind a dedicated empty D1 database, initialize it from this branch's schema and migrations, and use synthetic data only. Keep the V1 production and SSO preview bindings out of this project. V1 has a different migration 033. Reconcile the migration sequence separately before a customer release.

Set `V2_OWNER_PREVIEW_ENABLED=true`, `PLATFORM_OWNER_EMAIL`, and `APP_URL=https://saasspendtrack-owner-v2.pages.dev` only in the dedicated project. Set the following variables in the dedicated project’s Production environment, which serves its stable owner-preview hostname:

- `V2_ACCESS_TEAM_DOMAIN=https://saasspendtrack-pages.cloudflareaccess.com`
- `V2_ACCESS_AUD` to the Application Audience (AUD) Tag of the owner-only Access application that protects the stable hostname. In Zero Trust, open Access controls → Applications → the owner-preview application → Edit → Additional settings.

Cloudflare Access must forward `Cf-Access-Jwt-Assertion`. A verified platform owner opening either deep link receives an isolated preview session without email. The Worker serves the originally requested page directly. Assets and APIs require the established app session and retain their existing authorization checks. The Access-backed session expires by the JWT expiry. No migration is required.

The first preview uses `PUPM_ENABLED`, `DECISION_INTELLIGENCE_ENABLED`, `PLATFORM_AUDIT_ENABLED`, `AI_EXPLAINABILITY_ENABLED`, and `RENEWAL_AI_ANALYTICS_ENABLED`. Leave execution features off.

Verify founder access, synthetic financial and renewal data, and denial to signed-out users and other workspace owners. Verify that V2 endpoints are unavailable on production and on other preview hosts.

## Deployment

From the checkout of the reviewed commit, stage the allowlisted assets and same-commit Functions. Run this only after setting the two Access variables. The staging directory keeps other Wrangler configurations out of the deployment.

```sh
release_sha="$(git rev-parse HEAD)"
stage="$(node -e 'process.stdout.write(require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "sst-owner-v2-")))')"
node scripts/build-preview-us.mjs --owner-v2 --out "$stage/pages"
git archive "$release_sha" functions | tar -xf - -C "$stage"
(
  cd "$stage"
  npx wrangler@4.169.1 pages deploy ./pages --project-name saasspendtrack-owner-v2 --branch owner-v2 --commit-hash "$release_sha" --commit-dirty=false
)
```

Use the stable hostname for signed-in UAT. Open Financial Intelligence and AI Decision Analytics directly with an existing owner Access session and no app cookie. Verify each page opens without a magic link, its authenticated APIs load, and a non-owner is denied.
