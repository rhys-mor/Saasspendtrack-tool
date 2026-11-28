# V2 owner preview

Build with `node scripts/build-preview-us.mjs --owner-v2` and package Pages Functions from the same commit. The default static build excludes these assets.

Use the dedicated Cloudflare Pages project `saasspendtrack-owner-v2`. Keep Cloudflare Access owner-only and use the stable hostname. The middleware requires a signed-in platform owner for V2 pages, assets, and APIs. Existing workspace authorization still applies.

Bind a dedicated empty D1 database, initialize it from this branch's schema and migrations, and use synthetic data only. Keep the V1 production and SSO preview bindings out of this project. V1 has a different migration 033. Reconcile the migration sequence separately before a customer release.

Set `V2_OWNER_PREVIEW_ENABLED=true`, `PLATFORM_OWNER_EMAIL`, and `APP_URL=https://saasspendtrack-owner-v2.pages.dev` only in the dedicated project. Use preview-only email credentials. The first preview uses `PUPM_ENABLED`, `DECISION_INTELLIGENCE_ENABLED`, `PLATFORM_AUDIT_ENABLED`, `AI_EXPLAINABILITY_ENABLED`, and `RENEWAL_AI_ANALYTICS_ENABLED`. Leave execution features off.

Verify founder access, synthetic financial and renewal data, and denial to signed-out users and other workspace owners. Verify that V2 endpoints are unavailable on production and on other preview hosts.
