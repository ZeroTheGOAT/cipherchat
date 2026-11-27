# CipherChat

A production-grade, browser-based, end-to-end encrypted messaging web application—supporting 1-to-1 chats, encrypted media & file sharing, E2EE group chats, WebRTC voice/video calls, encrypted backups with recovery keys, and self-hosted LAN operation. No phone number required.

See `docs/PROJECT_REPORT.md` for the full final-year project report and `docs/crypto-format.md` for the cryptographic wire format specification.

## Key Features

- **Username-only accounts** — no phone number, no SIM-swap risk, no public directory
- **Browser-native E2EE** — non-extractable P-256 ECDH + ECDSA keys generated in Web Crypto and stored in IndexedDB; mandatory 30-digit safety-code verification with key-change suspension
- **Encrypted media & file sharing** — photos (inline preview + lightbox), videos, audio, and any document up to 25 MiB encrypted client-side with a random per-file AES-GCM-256 key and SHA-256 integrity hash
- **End-to-end encrypted group chats** — Sender Keys wrapped pairwise via ECDH + HKDF; the server never sees plaintext or unwrapped group keys
- **WebRTC voice & video calls** — direct peer-to-peer DTLS-SRTP encrypted audio/video calls with Socket.IO signaling
- **Real-app experience** — live online/offline presence, typing indicators, sent/delivered/read receipts, offline message queueing (7-day TTL with atomic ack & expiry), scannable QR invite links, and responsive mobile + desktop layout
- **Encrypted chat backups** — export & restore local chats using a user-held 160-bit recovery key (PBKDF2-SHA256 + AES-GCM-256)
- **Self-hostable & LAN-ready** — zero external PostgreSQL install (embedded PostgreSQL 19 built in), binds `0.0.0.0` with automatic LAN IP detection and offline QR sharing

## Quick Start

Requirements: **Node.js 20+ only.** No PostgreSQL install and no Docker required.

```bash
npm install   # installs shared, server, and client workspaces
npm run dev   # starts embedded Postgres (5499), relay (3001), and web app (5173)
```

Open `http://localhost:5173` in two browser profiles (e.g. normal + incognito window):

1. Sign up as two accounts (username + password, no phone number)
2. Click **Invite** to generate a single-use link & QR code (or click **Add** and enter their exact username)
3. Open the conversation, compare the identical 30-digit safety code, and click **Mark as verified**
4. Send encrypted messages, attach photos/videos/files, start a voice/video call, or click **Group** to create an E2EE group chat

### Database Inspection (Viva Proof)

While messages or files are stored on the server, connect any PostgreSQL client to `localhost:5499` (user `relayview`, password `relayview-local-dev`, database `postgres`) and inspect `queue_messages`, `media_blobs`, `group_sender_keys`, and `group_queue_messages`: only ciphertext and wrapped keys are stored—never plaintext.

## Tests & Verification

```bash
npm test          # 20 shared crypto unit tests + 27 server integration tests
npm run test:e2e  # 18 Playwright multi-browser E2E tests (requires `npx playwright install chromium` once)
npm run typecheck # TypeScript checks across shared, server, and client
npm run build     # Production Vite bundle (served by server when NODE_ENV=production)
```

## Repository Layout

```
shared/   Isomorphic Web Crypto, message envelopes, media/group/backup crypto, shared API types
server/   Express + Socket.IO relay, embedded PostgreSQL 19, media blobs, groups, WebRTC signaling
client/   React 19 + Vite + Astryx design system web app
docs/     Final-year project report (PROJECT_REPORT.md) and cryptographic specification (crypto-format.md)
```
