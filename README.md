# AI Feed Filter

A cross-browser extension (Chrome, Edge, Firefox, Safari) that filters noise from your social feeds with **AI topic filtering** (works out of the box or with **BYOK**), **custom expression rules**, **large moderation lists**, and **community-shared rules**.

## Supported Platforms

- **AI Topic Filtering**: X (Twitter), Reddit, Hacker News, YouTube, Bluesky, Threads, LinkedIn, and Substack
- **Expression Rules, Moderation Lists & Quick Block**: X (Twitter)

## Features

- **AI Topic Filtering**: Filter AI slop, engagement bait, politics, crypto hype, spoilers, self-promo, rage bait, or your own custom topics. Supports both hosted classification and **Bring Your Own Key (BYOK)** with custom System One / OpenAI-compatible endpoints and models.
- **Expression Engine (X)**: Filter posts by user profile fields, relationship status, tweet metadata, Unicode regexes, and community location signals — see [Rule Expression Reference](docs/rule-reference.md).
- **Large Moderation Lists (`.tfrule`)**: Stream-import and export multi-million-user lists stored in chunked extension IndexedDB without blocking the UI.
- **Community Rule Sharing**: Publish your own rules or subscribe to community rules (works both logged out and logged in) with automatic background sync and per-rule local action overrides.
- **Stats Dashboard**: Track lifetime and daily filtered activity across platforms (collapsed/marked, hidden, blocked), top matched rules/topics, and 30-day block logs.
- **Safety Built-in**: Your own posts and accounts you follow on X are always whitelisted; `block` actions include a delayed countdown toast with one-click **Undo**.

## Actions

| Action  | Description                                                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mark`  | Collapses the post into a compact banner showing the matched rule or AI topic, with one-click expand                                                                                  |
| `hide`  | Completely hides the post from the feed                                                                                                                                               |
| `block` | (X only) Hides the tweet immediately and blocks the account after a configurable delay (default 3s). A toast notification appears with an **Undo** button to cancel before execution. |

> **Warning**: The `block` action will block real accounts on X on your behalf. Use with caution. X may rate-limit blocking (~150 per 30 seconds). The delay + undo mechanism helps prevent accidental mass-blocking.

## Quick Rule Example (X)

```text
days_since(user.created_at) < 7
  && user.blue_verified == false
  && (tweet.text contains 'free' && tweet.text contains 'mint')
```

See [docs/rule-reference.md](docs/rule-reference.md) for all available fields, operators, functions, and examples.

## Documentation

- [Rule Expression Reference](docs/rule-reference.md) — Complete X field, operator, function, and example guide
- [Rule Lifecycle & State Transitions](docs/rule-lifecycle.md) — `local` / `subscribed` / `published` state machine and auth matrix

## Development

```sh
pnpm dev            # Start dev server (Chrome)
pnpm dev:firefox    # Start dev server (Firefox)
pnpm compile        # Type-check with TypeScript
pnpm test           # Run unit & Chromium browser tests (Vitest)
pnpm test:e2e       # Build and run Playwright extension E2E tests
pnpm build          # Build production bundle (Chrome)
pnpm build:firefox  # Build production bundle (Firefox)
pnpm zip            # Package production zip (Chrome/Edge)
```

### Debug logging

Add `?tf-debug` to any `x.com` URL (e.g. `https://x.com/home?tf-debug`) and reload to
enable detailed console logging: parsed tweet data per intercepted API response
(`[tf][api]`), rule evaluation results per tweet (`[tf][match]`), and whitelist
skips — your own tweets and tweets from followed users are always excluded from
rule matching (`[tf][skip]`). Prefixes are color-coded: orange = matched rule,
green = api data, blue = match results, gray = skips. The flag is read once at
page load, so reload after adding/removing it. Without the flag all debug calls
are no-ops.

## Credits

- The AI Filter feature is inspired by [GoodVibes](https://goodvibes.tools/).
