# Contributing to AI Feed Filter

Thanks for your interest in contributing to **AI Feed Filter**!

## Ways to Contribute

- **Report AI false positives / false negatives**: Use the **AI Filter Sample** issue template to share real posts that were missed or wrongly collapsed — real-world examples are the highest-leverage way to improve built-in presets.
- **Share rule ideas & platform adapters**: Open a Discussion or Issue for custom X expression rules, new platform support, or DOM selector fixes when a site updates its layout.
- **Submit Pull Requests**: Bug fixes, selector updates, i18n, UI polish, and tests are all welcome.

> **Mirror note**: This public repository is automatically synced one-way from the maintainer's main monorepo. Feel free to open Pull Requests directly here — accepted PRs may be integrated upstream and synced back to `main` with full `Co-authored-by` credit preserved.

## Local Development

Requirements: Node.js 22+ and pnpm 12+.

```sh
pnpm install
pnpm dev            # Start Chrome dev build
pnpm dev:firefox    # Start Firefox dev build
pnpm compile        # TypeScript typecheck
pnpm test           # Unit + Chromium browser tests (Vitest)
pnpm test:e2e       # Build and run Playwright extension E2E tests
pnpm build          # Production Chrome bundle (.output/chrome-mv3)
```

Before opening a PR, please make sure `pnpm compile`, `pnpm test`, and `pnpm build` pass locally.
