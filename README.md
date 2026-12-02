# ai.newsletter

**AI News Daily**: what shipped in AI in the last 24 hours, written every morning and sent at 6am Pacific.

- Subscribe and read: https://ai.bl0ggers.com (the source of truth; subscribers are emailed from there)
- Mirror: https://ai.newsletter.pit.world (Moshpit name `ai.newsletter`, a static site on c0mpute hosting)

## How it flows

```
05:45 PT  systemd timer (vienna) -> bun src/daily.ts
            gather: rssamplifier AI topic river + nichedb (models, MCP servers, research, news)
            write:  @profullstack/ai-providers, c0mpute first, OpenAI/Anthropic fallback
                    (the model cites items by number; we insert the real links)
06:00 PT  POST ai.bl0ggers.com/api/v1/posts  channel=newsletter, broadcast  -> subscribers emailed
            bl0ggers emits post.published (Standard Webhooks, @profullstack/webhooks)
          -> https://ai-newsletter.pwa.pit.world/webhooks/bl0ggers (dev2 edge -> vienna:3296)
             src/server.ts verifies, stores, rebuilds the static site,
             `c0mpute hosting publish --name ai-newsletter --domain ai.newsletter`
          -> ai.newsletter.pit.world serves the new issue
hourly    src/sync.ts pulls every published issue from the bl0ggers API (heals lost deliveries)
```

## Commands

```sh
bun src/daily.ts --dry-run    # gather + write, print the issue
bun src/daily.ts --draft      # save as a draft on bl0ggers (no email)
bun src/daily.ts --now        # publish without waiting for 06:00 PT
bun src/sync.ts               # pull from bl0ggers, rebuild, publish the mirror
bun src/publish.ts            # rebuild + publish the mirror
bun test
```

## Deploy (vienna, `ssh devchovy`)

Code `/mnt/vdb/src/ai.newsletter`, data `/mnt/vdb/ai-newsletter` (issues, built site, the
publisher's own c0mpute identity under `node/`, `env`). Units in `deploy/` run as `anthony`:
`ai-newsletter.service` (receiver) and `ai-newsletter-daily.timer`. See `deploy/env.example`.
c0mpute hosting work never runs on dev2.
