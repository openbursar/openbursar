## What and why

## Checks
All pass with `OWNER_PASSPHRASE=ci-test-passphrase-0000000000`:
- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run test:node`
- [ ] `npm run test:server`
- [ ] `npm run build`
- [ ] `npx wrangler deploy --dry-run` (bundle size: )
- [ ] `npm run check:docs`

## Docs
- [ ] Does this change a UI label, a setup step, an env var, a limit or a route? If so, I updated `docs/` (and `docs/ui-labels.txt` for renamed labels), or I explain below why not.
