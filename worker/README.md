# STK LEADER — отзывы и модерация

Backend is intentionally separate from the static company website and from STK LEADER PRO.

## Free-tier deployment outline
1. Create a Cloudflare account and stay on Workers Free. Do not enable a paid plan or billing.
2. Install Wrangler locally: `npm install -g wrangler`, then `wrangler login`.
3. From this directory create the D1 database: `wrangler d1 create stk-leader-reviews`. Put the returned database_id into wrangler.toml.
4. Initialize schema: `wrangler d1 execute stk-leader-reviews --remote --file=schema.sql`.
5. Set the administrator identity as a private Worker secret: run `wrangler secret put ADMIN_EMAIL` and enter `stk-lider@list.ru` when prompted. Never place this email in public website code or `[vars]`. Then deploy: `wrangler deploy`.
6. In Cloudflare Workers & Pages > stk-leader-reviews > Settings/Access, protect the Worker paths `/admin*` and `/api/admin/*` with Cloudflare Access. Use One-time PIN and an allow policy containing only your own email. Do not protect public `/api/reviews`.
7. Set the Worker public URL in `reviews.html` as `data-api-base` (see integration note below), then publish the updated static site.

## Secrets and safety
- Access is checked inside the Worker; the authenticated email must exactly match ADMIN_EMAIL.
- Never put a password, token, or database credential in website JavaScript.
- The admin page is served by the Worker at /admin and the pending queue is private.
- Public API returns only approved reviews. New submissions are pending by default.
- Free plans have usage limits. If limits are exceeded, operations may pause until reset; do not upgrade automatically.

## Important
The Worker is not live until deployed into an account and D1 is initialized. No production domain or DNS is changed by these source files.
