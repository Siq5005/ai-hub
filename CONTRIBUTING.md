# Contributing to AI Hub

Thank you for your interest in contributing to AI Hub!

## Development Workflow

1. Ensure you are running **Node.js `^22.15.0 || >=23.8.0`**.
2. Install dependencies and run the full build + live verification suite:

```bash
npm install
npm run build
npm test
npm run check:release
```

## Coding & Security Guidelines

- **Zero hardcoded personal paths or secrets**: Never commit local user paths or API credentials. `npm run check:release` enforces this automatically.
- **No wildcard CORS / unauthenticated HTTP writes**: Keep all HTTP API routes loopback-only and protected by session token + `Host`/`Origin` validation.
- **Mechanical guards for every bug fix**: Whenever fixing a bug or edge case, add a regression assertion in `test/verify.mjs`.
- **Single source of version**: Update `src/version.mjs`, `package.json`, and `plugin/plugin.json` together (verified by `scripts/release-check.mjs`).
