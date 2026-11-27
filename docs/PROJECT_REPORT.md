# CipherChat: Real-Time End-to-End Encrypted Web Messaging Application

**Final-Year Project Report**

---

## Abstract

Mainstream messaging platforms either store plaintext messages on centralized servers or undermine their end-to-end encryption (E2EE) guarantees through mandatory phone-number registration, unencrypted cloud backups, closed-source clients, and total dependence on external internet infrastructure. **CipherChat** is a browser-based, real-time messaging application engineered so that the server functions strictly as an untrusted ciphertext relay. Using the browser's native Web Crypto API, CipherChat generates non-extractable P-256 ECDH and ECDSA key pairs inside IndexedDB, enforces manual 30-digit pairwise safety-code verification before first communication, and protects all 1-to-1 messages, encrypted media and file attachments, end-to-end encrypted group conversations (via pairwise-wrapped Sender Keys), and WebRTC voice/video calls (DTLS-SRTP) without ever exposing plaintext or private keys to the server. Accounts require only a username and password—no phone number or SIM card—and users can export and restore encrypted chat backups protected by a user-held 160-bit recovery key. Designed with zero external database installation via embedded PostgreSQL 19 and LAN interface binding with offline QR-code sharing, CipherChat can be self-hosted on a local Wi-Fi or hotspot network during internet outages. Automated verification—comprising 20 cryptographic unit tests, 27 server integration tests, and 18 end-to-end Playwright browser tests—formally confirms the server-blind ciphertext boundary across all messaging, media, and group pipelines.

---

## 1. Introduction

### 1.1 Background

Instant messaging has become primary infrastructure for personal, medical, legal, financial, and organizational communication. Despite widespread marketing of "encryption," practical privacy depends on the entire lifecycle of keys, identities, media, backups, and network infrastructure—not merely transport-layer TLS between a client and a provider's server.

### 1.2 Problem Statement & Gaps in Existing Applications

Analysis of widely deployed messaging systems reveals six structural weaknesses:

1. **Encryption is not always enabled by default.** Platforms such as Telegram restrict end-to-end encryption to manually initiated 1-to-1 "Secret Chats," leaving standard chats and all group chats stored in server-readable form.
2. **Backups quietly weaken encryption.** Unencrypted cloud backups (e.g., default Google Drive / iCloud snapshots historically used by mainstream apps) expose complete conversation histories outside the E2EE boundary.
3. **Phone numbers couple identity to telecom infrastructure.** Requiring a phone number exposes users to SIM-swap attacks, social-graph harvesting, and involuntary identity linkage.
4. **Centralized infrastructure fails during internet shutdowns.** In regions experiencing periodic internet suspensions or poor connectivity (including campus, protest, and disaster scenarios), cloud-dependent messengers stop functioning completely.
5. **Media and group messaging are often second-class citizens.** File sharing and multi-party chats frequently drop out of the strict client-side encryption model or leak file metadata in plaintext.
6. **Closed-source implementations demand blind trust.** Users and auditors cannot independently inspect the database or cryptographic wire format to verify privacy claims.

### 1.3 Objectives

CipherChat was designed and built to satisfy the following concrete objectives:

- **End-to-end encrypted messaging by default** for both 1-to-1 chats and multi-member group conversations, with zero plaintext or private-key exposure to the server.
- **No phone number required** — username/password accounts paired with one-time expiring invite links, scannable QR codes, and exact-match contact discovery (no public user directory).
- **Mandatory key verification & tamper detection** — pairwise 30-digit safety codes with local fingerprint pinning and automatic chat suspension on key rotation.
- **Encrypted media & file sharing** — client-side AES-GCM-256 encryption with per-file keys and SHA-256 ciphertext integrity verification for images, videos, audio, and arbitrary documents up to 25 MiB.
- **End-to-end encrypted group chats** — Sender Keys wrapped pairwise per member via ECDH + HKDF so each message is encrypted once for the group without exposing group keys to the server.
- **Real-time voice & video calls** — peer-to-peer WebRTC media protected by DTLS-SRTP, with authenticated Socket.IO signaling.
- **Encrypted backups with user-held recovery keys** — client-side PBKDF2-SHA256 + AES-GCM-256 export/restore so device loss does not require surrendering plaintext to a server.
- **Self-hostable & LAN-ready operation** — single-command startup with embedded PostgreSQL 19, LAN IP discovery, and offline QR sharing so users on a local Wi-Fi or hotspot can communicate without external internet access.

---

## 2. System Architecture

### 2.1 High-Level Overview

CipherChat is organized as a three-package TypeScript monorepo (`npm workspaces`):

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         Client Browser (React 19)                       │
│  ┌─────────────────┐  ┌────────────────────┐  ┌──────────────────────┐  │
│  │ Astryx UI Layer │  │ Web Crypto Engine  │  │ IndexedDB (idb)      │  │
│  │ Chats, Groups,  │  │ ECDH/ECDSA P-256,  │  │ Non-extractable keys │  │
│  │ Media, Calls,   │  │ HKDF, AES-GCM-256, │  │ Ciphertext history   │  │
│  │ Profile, Backup │  │ Sender Keys, PBKDF2│  │ Verified pins        │  │
│  └────────┬────────┘  └─────────┬──────────┘  └──────────┬───────────┘  │
└───────────┼─────────────────────┼────────────────────────┼──────────────┘
            │ HTTPS/HTTP REST + Socket.IO (Ciphertext & Signaling Only)
            │ + Direct Peer-to-Peer WebRTC (DTLS-SRTP Audio/Video)
┌───────────▼─────────────────────────────────────────────────────────────┐
│                   Relay Server (Node.js + Express + Socket.IO)          │
│  • Auth & Sessions (Argon2id + HttpOnly SameSite=Strict cookies)        │
│  • Blind Ciphertext Queue (7-day TTL, atomic ack/expiry sweep)          │
│  • Opaque Encrypted Media Blob Store (25 MiB cap, membership-gated)     │
│  • Group Coordination & Wrapped Sender Key Relay                        │
│  • Ephemeral Presence, Typing, Read Receipts & WebRTC Signaling         │
│  • Embedded PostgreSQL 19 (zero external install, ACID transactions)    │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Technology Stack

| Layer | Technology | Rationale |
|---|---|---|
| **Shared Core** | TypeScript + Web Crypto API (`crypto.subtle`) | Isomorphic cryptographic primitives shared identically between browser and Node 20+ test harness |
| **Web Client** | React 19, Vite 8, React Router 7, Astryx Design System | Responsive desktop + mobile master-detail UI, accessible components, strict theme tokens |
| **Client Storage** | IndexedDB (`idb`) | Stores structured-cloned non-extractable `CryptoKey` objects and ciphertext message history |
| **Realtime & Calls** | Socket.IO 4.8, WebRTC (`RTCPeerConnection`) | Authenticated low-latency delivery, presence, typing, read receipts, and DTLS-SRTP media calls |
| **Backend Server** | Node.js 20+, Express 5, TypeScript | REST API, binary media upload/download, strict CSP & security headers, rate limiting |
| **Database** | Embedded PostgreSQL 19 (`embedded-postgres` + `pg`) | Real ACID PostgreSQL with zero setup; supports external PostgreSQL in production via config |
| **Password Hashing** | Argon2 (`argon2`) | Memory-hard password derivation resistant to GPU/ASIC brute force |
| **QR Generation** | `qrcode` (client-side) | Generates scannable invite & LAN QR codes completely offline with zero third-party requests |
| **Testing** | Vitest (unit & integration), Playwright (multi-browser E2E) | Automated verification of crypto invariants, DB ciphertext boundaries, and full UI workflows |

---

## 3. Cryptographic Design

All cryptographic operations use standard, audited primitives exposed by the browser's native Web Crypto API—no custom cryptographic primitives are hand-rolled.

### 3.1 Identity Keys & Key Bundle Binding

On account registration, the browser generates two NIST P-256 key pairs:

1. **ECDH P-256** (`deriveBits`) — used for shared-secret agreement.
2. **ECDSA P-256 / SHA-256** (`sign`, `verify`) — used to bind the account's public keys together.

Both private keys are created with `extractable: false` and persisted as structured-cloned `CryptoKey` objects in IndexedDB. Even client-side script execution cannot export raw private key bytes.

Before publishing to the server, the client computes a canonical key-binding signature:

```
bindingPayload = "relayview:keybind:v1" || accountId(16 bytes) || ecdhX(32) || ecdhY(32) || ecdsaX(32) || ecdsaY(32)
bindingSig     = ECDSA-SHA256-Sign(ecdsaPrivate, bindingPayload)
```

Both the server (defense-in-depth on registration/rotation) and every peer client (before trusting any key bundle) verify `bindingSig`.

### 3.2 Fingerprints & Manual Safety-Code Verification

Each account's fingerprint is the SHA-256 hash of its account UUID and both public keys:

```
fp(A) = SHA-256("relayview:fingerprint:v1" || accountId || ecdhX || ecdhY || ecdsaX || ecdsaY)
```

For any pair of users $(A, B)$, fingerprints are ordered lexicographically $(\text{fp}_{\text{lo}}, \text{fp}_{\text{hi}})$ and hashed:

```
safetyDigest = SHA-256("relayview:safety:v1" || fp_lo || fp_hi)
```

The first 24 bytes are formatted into six 5-digit decimal groups (`XXXXX XXXXX XXXXX XXXXX XXXXX XXXXX`). Both parties compute the exact same 30-digit code regardless of order.

- **Key Pinning:** Confirming the safety code pins the peer's hex fingerprint in IndexedDB. Sending and calls remain locked until verified.
- **Key-Change Suspension:** Whenever a chat is opened, the client fetches the peer's live key bundle. If its fingerprint differs from the pinned value (e.g., key regeneration or attempted server substitution), the chat immediately suspends with a warning until re-verified.

### 3.3 1-to-1 Direction Keys & Message Envelope v1

Given Alice's ECDH private key and Bob's ECDH public key, ECDH produces a 256-bit shared secret $S$. Direction-separated AES-GCM-256 keys are derived using HKDF-SHA-256:

```
salt = 0x00 * 32
info = "relayview:v1:chat:" || chatId || ":dir:" || senderId || ">" || recipientId
K_dir = HKDF-SHA-256(S, salt, info) -> AES-GCM-256
```

Encoding direction inside `info` guarantees that $A \to B$ and $B \to A$ use cryptographically independent keys, preventing reflection attacks.

Every message uses a fresh random 96-bit IV (`crypto.getRandomValues`) and binds a **69-byte Additional Authenticated Data (AAD)** header into the AES-GCM authentication tag:

| Offset | Length | Field |
|---|---|---|
| 0 | 1 byte | Protocol version (`0x01`) |
| 1 | 16 bytes | `chatId` (or `groupId`) UUID bytes |
| 17 | 16 bytes | `senderId` UUID bytes |
| 33 | 16 bytes | `messageId` UUID bytes |
| 49 | 12 bytes | 96-bit AES-GCM IV |
| 61 | 8 bytes | `clientSentAt` (Unix ms, big-endian uint64) |

Modifying any single bit of the ciphertext, tag, sender ID, chat ID, message ID, IV, or timestamp causes GCM decryption to fail, and the client refuses to acknowledge the tampered message.

### 3.4 Encrypted Media & File Sharing

To support photos, videos, audio clips, and documents up to 25 MiB without inflating message envelopes or exposing file contents to the server:

1. The sender generates a fresh random 256-bit AES-GCM key $K_{\text{file}}$ and 96-bit IV $\text{IV}_{\text{file}}$.
2. The raw file bytes are encrypted in the browser under $(K_{\text{file}}, \text{IV}_{\text{file}})$.
3. The sender computes $H = \text{SHA-256}(\text{ciphertext})$.
4. The opaque ciphertext blob is uploaded via `POST /api/media` (`application/octet-stream`) scoped to the chat or group; the server never receives the filename, MIME type, or encryption key.
5. A structured payload containing `{ mediaId, fileName, mimeType, size, keyB64, ivB64, sha256B64, caption }` is encrypted inside the normal E2EE message envelope.
6. The recipient decrypts the envelope, downloads the opaque blob via `GET /api/media/:id` (membership-checked), verifies $\text{SHA-256}(\text{blob}) == H$, decrypts the bytes in memory, and renders an inline preview or download via an ephemeral `blob:` Object URL (revoked on logout).

### 3.5 End-to-End Encrypted Group Chats (Sender Keys)

CipherChat implements a Sender Keys architecture for group conversations:

1. Each member $u$ generates a random 256-bit symmetric **Sender Key** $K_{g,u}$ for group $g$.
2. For every other member $v \in g$, $u$ derives a pairwise wrapping key via ECDH + HKDF (`info = "cipherchat:v1:groupkey:" || groupId || ":" || u || ">" || v`) and encrypts $K_{g,u}$ with AES-GCM-256.
3. The batch of pairwise-wrapped keys is uploaded to `POST /api/groups/:id/keys` and pushed in real time via Socket.IO (`group:key`). The server sees only opaque wrapped blobs.
4. When sending a group message (text or encrypted media), $u$ encrypts the payload **once** under $K_{g,u}$ using the standard 69-byte AAD (binding `groupId`, `senderId`, `messageId`, `iv`, `clientSentAt`).
5. Each group member unwraps $u$'s Sender Key using their pairwise ECDH secret, stores it in IndexedDB, decrypts the group message, and acknowledges delivery.

### 3.6 WebRTC Voice & Video Calls

1-to-1 voice and video calls use standard WebRTC (`RTCPeerConnection`):

- **Signaling:** SDP offers/answers and ICE candidates travel through the authenticated Socket.IO connection (`call:offer`, `call:answer`, `call:ice`, `call:reject`, `call:hangup`), strictly restricted to verified participants of the same conversation.
- **Media Encryption:** WebRTC mandates DTLS-SRTP encryption for all audio and video streams directly between peers. On a local Wi-Fi/LAN network, host ICE candidates connect peers directly without requiring internet access.

### 3.7 Encrypted Chat Backup & Recovery Key

Users can export their local conversation history without trusting any cloud provider:

1. The browser generates a 160-bit human-readable **Recovery Key** formatted as 8 groups of 4 unambiguous Base32 characters (`XXXX-XXXX-…`).
2. A 256-bit AES-GCM key is derived from the recovery key and a random 16-byte salt using **PBKDF2-SHA-256 (100,000 iterations)**.
3. The IndexedDB snapshot (messages, contacts, group messages, sender keys) is encrypted with a fresh 96-bit IV and downloaded as a `.cipherchat` file.
4. Restoring requires both the `.cipherchat` file and the user's recovery key; wrong keys fail GCM authentication cleanly.

---

## 4. Database Schema & Server Design

CipherChat runs an embedded PostgreSQL 19 instance managed automatically by Node (`server/src/db.ts`), including stale `postmaster.pid` recovery after unclean shutdowns and idempotent SQL migrations (`0001_init.sql`, `0002_media_and_groups.sql`).

### 4.1 Relational Tables

- `users` — `id (UUID PK)`, `username (unique lowercase)`, `password_hash (Argon2)`, `created_at`
- `key_bundles` — `account_id (FK users)`, `bundle (JSONB PublicKeyBundle)`, `updated_at`
- `sessions` — `token_hash (SHA-256 BYTEA PK)`, `user_id`, `expires_at`
- `invites` — `token_hash (SHA-256 BYTEA PK)`, `inviter_id`, `expires_at`, `used_at`, `used_by`
- `chats` — `id (UUID PK)`, canonical pair `(user_a, user_b)` unique
- `queue_messages` — active offline ciphertext queue (`message_id PK`, `chat_id`, `sender_id`, `recipient_id`, `envelope JSONB`, `accepted_at`, `expires_at`)
- `message_status` — terminal delivery/expiry records (`delivered` | `expired`), no ciphertext
- `media_blobs` — `id (UUID PK)`, `uploader_id`, `chat_id`, `group_id`, `ciphertext (BYTEA)`, `byte_length`
- `groups`, `group_members` — group metadata and membership (`admin` | `member`)
- `group_sender_keys` — pairwise-wrapped AES-GCM blobs `(group_id, sender_id, recipient_id, key_version)`
- `group_queue_messages` — per-recipient offline ciphertext queue for group messages

### 4.2 Atomic Queue & Expiry Guarantees

- **Offline Queueing:** When a recipient is offline, ciphertext envelopes wait in `queue_messages` for up to 7 days (`QUEUE_TTL_HOURS`).
- **Ack-After-Persist:** Recipients acknowledge a message (`POST /api/messages/ack`) *only after* structural validation, key-bundle verification, AES-GCM decryption, and IndexedDB persistence succeed.
- **Atomic Deletion:** The server deletes the ciphertext row from `queue_messages` and records `delivered` in `message_status` inside a single PostgreSQL transaction.
- **Race-Safe Expiry:** A periodic sweep expires overdue messages atomically; a late acknowledgement can never retroactively convert an expired record into `delivered`.

### 4.3 Security Hardening

- **Content-Security-Policy (CSP):** Strict `default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, permitting `blob:` only for `img-src` and `media-src` (in-memory decrypted media & WebRTC streams).
- **Session Security:** `HttpOnly`, `SameSite=Strict` opaque random tokens stored hashed (SHA-256) in Postgres; password changes invalidate all other active sessions.
- **Rate Limiting:** Per-IP sliding-window limiters on authentication, invite/contact lookup, messaging, media upload, and group endpoints.
- **Account Deletion:** `DELETE /api/me` requires password confirmation, atomically purges sessions, key bundles, chats, queues, media blobs, and group memberships, and wipes the client's IndexedDB stores.

---

## 5. Self-Hosted & Offline LAN Operation

CipherChat binds both the Express relay (`0.0.0.0:3001`) and the Vite web client (`host: true`, port `5173`) to all local network interfaces. The server inspects `os.networkInterfaces()` via `GET /api/network-info` to detect active Wi-Fi or mobile-hotspot IPv4 addresses.

- In the **Invite** dialog, users can toggle between the standard link and **Local Wi-Fi (`192.168.x.x`)**, generating an offline scannable QR code on the fly.
- In **Profile**, the detected local network address is shown with one-click copy.
- When external internet connectivity is unavailable (e.g., local hotspot or campus LAN), one laptop runs CipherChat with `npm run dev` (or production build `NODE_ENV=production`) and peers on the same Wi-Fi exchange end-to-end encrypted messages, media, group messages, and WebRTC calls with zero external internet dependency.

*(Browser note: Web Crypto `crypto.subtle` and WebRTC `getUserMedia` require a browser Secure Context—HTTPS or `localhost`. For multi-device LAN testing over plain HTTP, Chromium-based browsers support whitelisting the LAN origin via `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, or serving behind a local TLS reverse proxy / self-signed certificate.)*

---

## 6. Verification & Testing Results

CipherChat is verified by **65 automated tests** across three tiers, plus static typechecking and design-system auditing:

| Suite | Command | Scope | Result |
|---|---|---|---|
| **Shared Crypto Unit Tests** | `npm run test -w @relayview/shared` | Key bundle signatures, fingerprint & safety-code commutativity, 69-byte AAD layout, single-bit tamper rejection, direction-key separation, per-file AES-GCM + SHA-256 media encryption, group Sender Key wrap/unwrap & cross-member isolation, PBKDF2+AES-GCM backup encryption | **20 / 20 passed** |
| **Server Integration Tests** | `npm run test -w @relayview/server` | Real embedded Postgres + Express + Socket.IO: signup/login/rename/password/delete, encryption boundary (SQL scans confirm plaintext never enters `queue_messages`, `media_blobs`, or `group_queue_messages`), atomic ack/expiry, dedupe/409 conflicts, outsider 404 scoping, presence/typing/read receipts/WebRTC signaling, `/api/network-info` | **27 / 27 passed** |
| **Playwright Multi-Browser E2E** | `npm run test:e2e` | Isolated Chromium browser profiles against production build: invite + QR flow, pairwise safety code verification, offline queue & catch-up, live delivery & read receipts, expiry, key-change suspension, encrypted file upload/download + DB plaintext proof, 3-user E2EE group chat, profile rename/password/backup/delete, mobile Pixel 7 viewport | **18 / 18 passed** |
| **TypeScript Strict Check** | `npm run typecheck` | Full type verification across `shared`, `server`, and `client` | **0 errors** |
| **Production Build & Audit** | `npm run build` + `npx astryx doctor --built dist` | Minified Vite production bundle + Astryx accessibility/prop/style audit | **26 pass, 0 fail** |

---

## 7. Security Analysis, Threat Model & Limitations

### 7.1 What CipherChat Defends Against

- **Passive Server Compromise / Database Breach:** All messages, media blobs, and group messages are stored strictly as AES-GCM-256 ciphertext; database dumps yield zero plaintext.
- **Active Ciphertext or Header Tampering:** 69-byte AAD + 128-bit GCM authentication tag + SHA-256 media digest ensure any bit flip is detected and rejected before acknowledgement.
- **Man-in-the-Middle Key Substitution:** Mandatory 30-digit pairwise safety-code verification and fingerprint pinning detect key substitution and suspend the conversation immediately.
- **SIM-Swap & Phone Harvesting:** No phone numbers are collected or required at any point.
- **Session Hijacking & Brute Force:** Argon2 password hashing, SHA-256-hashed `HttpOnly` `SameSite=Strict` cookies, rate limiting, and session invalidation on password change.

### 7.2 Documented Limitations & Future Work

An honest security engineering assessment recognizes the following architectural trade-offs scoped as future work:

1. **Static ECDH vs. Forward Secrecy (Double Ratchet):** 1-to-1 chats currently derive direction keys from static ECDH P-256 keys. Compromise of a device's IndexedDB private key would allow decrypting past captured ciphertexts. Integrating **X3DH + Double Ratchet** (Signal Protocol) replaces the key-derivation layer while keeping the existing envelope, queue, media, and UI architecture intact.
2. **Metadata Visibility on the Relay:** While message contents and file names/types are encrypted, the relay still observes routing metadata (`senderId`, `recipientId`, timestamps, message sizes) necessary for queueing and delivery. **Sealed Sender** envelopes and traffic padding are natural next steps.
3. **Browser Endpoint Trust:** As with all web-based E2EE apps, a compromised server could serve modified JavaScript to browsers. Code-signing extensions or native desktop/mobile wrappers (e.g., Electron/Tauri/Capacitor) mitigate this risk.
4. **Multi-Device Sync:** Account keys live inside a single browser profile's IndexedDB; switching browsers requires either restoring an encrypted backup or rotating keys (which prompts contacts to re-verify). Device-linking via QR-code key transfer is planned future work.

---

## 8. Conclusion

CipherChat demonstrates that strong end-to-end encryption, modern usability, and self-hostable resilience can coexist in a clean, production-grade web application. Every major communication modality—1-to-1 text, photos/videos/files, multi-party group chats, voice/video calls, and chat backups—is protected client-side before bytes ever leave the browser, with automated unit, integration, and multi-browser tests verifying both functionality and cryptographic boundaries end to end.
