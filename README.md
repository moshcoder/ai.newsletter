# ai.newsletter

**AI News Daily**: what shipped in AI in the last 24 hours, written every morning and sent at 6am Pacific.

- Subscribe and read: https://ai.bl0ggers.com (the source of truth; subscribers are emailed from there)
- Mirror: https://ai.newsletter.pit.world (Moshpit name `ai.newsletter`, a static site on c0mpute hosting)
- Daily game: an original ten-question round, generated c0mpute-first and published on https://pit.world/games/

## How it flows

```
05:45 PT  systemd timer (vienna) -> bun src/daily.ts
            gather: rssamplifier AI topic river + nichedb (models, MCP servers, research, news)
            write:  @profullstack/ai-providers, c0mpute first, OpenAI/Anthropic fallback
                    (the model cites items by number; we insert the real links)
            game:   generate one original ten-question round, c0mpute first, publish to pit.world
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

## Profullstack users (dev2, myna)

`src/profullstack-send.ts` mails each day's issue to every Profullstack user
(myna list `AI_MYNA_LIST`, default `profullstack-users-2026-12-04`) at 06:15
Pacific, after the issue is live. It runs on dev2, where myna and the bl0ggers
database are: user units `deploy/ai-newsletter-myna.{service,timer}`, code in
`~/.local/share/ai-newsletter-myna/app`. Every message carries myna's footer
unsubscribe link plus RFC 8058 List-Unsubscribe/-Post headers; opt-outs are
global in myna and pulled (`sync-optouts`) before each send, and Resend
bounced/complained addresses from the last 48 h are opted out first. Ends with
the @profullstack/cross-promo block. `--test <addr>` sends one copy, `--dry-run`
prints the body.

Myna loads its private environment from `AI_MYNA_ENV` or
`~/.local/share/ai-newsletter-myna/env`. The daily games cohort needs
`PIT_ADMIN_TOKEN` there to read confirmed opt-ins; keep the file owned by
`anthony` with mode `0600`.

### Email layouts and experiments

The Profullstack send renders three email-safe, table-based layouts from the
`editorial`, `split`, and `midnight` @profullstack/css looks. Each variant has
inline colors, a date and read-online bar, hero art, a welcome and teaser,
numbered story cards with source thumbnails where feeds provide them, a tool
quick-start, recent archive links, and Myna's normal unsubscribe footer.
`--test <addr>` sends one copy of each layout to that address and never starts
a list send.

For a live issue, the pipeline registers its HTTPS links and experiment with
ai.bl0ggers.com, then gives the three rendered layouts to Myna. Myna's stable
per-contact split is preserved. First-party links and the open pixel record
unique events by issue and variant. Delivery IDs are synced back without email
addresses. The publication dashboard's Email performance page shows counts;
the unique click-through rate picks a winner only after 500 sends per layout
and a Bonferroni-adjusted 5% significance threshold. A selected layout becomes
the default for later publication emails. Open rates are reported, not used
for winner selection, because mailbox image proxies can inflate them.

Confirmed daily-game opt-ins and the AI daily list are deduplicated into one
Myna message per address; users on both lists receive the AI issue and game
round together. Game signups are double opt-in and game messages include
Myna's one-click unsubscribe.
