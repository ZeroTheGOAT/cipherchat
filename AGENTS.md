# Relay View — project guide for agents

Final-year project: browser E2EE 1:1 chat whose signature feature is the
sender-facing **Relay View** panel (per-message relay-queue visibility).

## Commands

- `npm install` — installs everything (npm workspaces: shared/server/client)
- `npm run dev` — runs BOTH relay (localhost:3001) and web app (localhost:5173).
  Scripts are intentionally flat (`node --watch --import tsx` + `vite client`
  invoked directly by concurrently): on Windows, nesting `npm run -w` or
  `tsx watch` under concurrently breaks silently — cmd-shim layers lose the
  IPC handles tsx's watcher needs. Do not reintroduce nesting.
- `npm test` — shared crypto unit tests + server integration tests (vitest)
- `npm run test:e2e` — Playwright suite; boots its own production-mode server
  on port 3099 with embedded Postgres on 5533; needs `npx playwright install chromium` once
- `npm run typecheck` — all three packages
- `npx vite build` in `client/` — production build (server serves it when NODE_ENV=production)

## Non-obvious facts

- No PostgreSQL install needed: `embedded-postgres` runs a real PG 19 from
  Node; dev data lives in `server/.pg-data/` (gitignored, path anchored to the
  server package in config.ts so it is CWD-independent), port 5499, user/pass
  `relayview`/`relayview-local-dev`. A stale `postmaster.pid` is detected and
  removed automatically after unclean shutdowns.
- `shared/` is consumed as TypeScript source directly (no build step);
  subpath imports like `@relayview/shared/crypto` map in its package.json exports.
- Astryx CLI is the source of truth for component APIs: `npx astryx component <Name>`.
  Its own guide lives in `client/AGENTS.md`. UI must be Astryx components — no raw divs.
- The composer textbox is contenteditable with accessible name "Message input" (not a textarea).
- `clientSentAt` is in the AES-GCM AAD; relay acceptance time is server metadata — never mix.
- Expiry tests manipulate `expires_at` directly in SQL; the sweep then resolves terminal state.
- Key architectural invariants are documented in `docs/crypto-format.md` — read before touching crypto.
