# Relay View — Cryptographic Implementation Note

This is the exact specification of the v1 message format referenced by the
project brief. The same code (`shared/src/envelope.ts`, `shared/src/crypto.ts`)
produces these bytes on both clients; the relay validates structure but can
never decrypt.

## 1. Account keys

Each account holds two P-256 key pairs, generated in the browser with the
Web Crypto API. Both **private keys are non-extractable** and are stored as
structured-cloned `CryptoKey` objects in IndexedDB, scoped to the account.
(Per the WebCrypto spec, public keys of a generated pair remain exportable
even when the pair is generated non-extractable.)

| Key | Algorithm | Usages |
|---|---|---|
| Key-agreement key | ECDH P-256 | `deriveBits` (private), agreement input (public) |
| Signing key | ECDSA P-256, SHA-256 | `sign`/`verify` |

### Key bundle binding

The published bundle is `{ accountId, ecdhPub, ecdsaPub, bindingSig }`.
`bindingSig` is an ECDSA/SHA-256 signature (by the signing key) over:

```
"relayview:keybind:v1" || accountId(16 raw bytes) || ecdhX || ecdhY || ecdsaX || ecdsaY
```

Coordinates are the fixed 32-byte big-endian values from the JWK. Clients
MUST verify this signature before using a bundle. The relay also verifies
it before accepting a bundle at signup or key replacement, but this is
defense-in-depth only — the trust root is manual verification, not the relay.

### Fingerprints and the safety code

Per-account fingerprint:

```
SHA-256( "relayview:fingerprint:v1" || accountId(16) || ecdhX || ecdhY || ecdsaX || ecdsaY )
```

Pairwise safety code: order the two accounts' fingerprints lexicographically,
then `SHA-256( "relayview:safety:v1" || fpLo || fpHi )`. The first 24 bytes of
the digest are rendered as six groups of five digits (each group =
big-endian uint32 mod 100000, zero-padded). Both sides compute the identical
code regardless of who verifies whom — verified by automated test.

Verification pins the peer's fingerprint in IndexedDB. Sending is blocked
until a pin exists, and suspended if the peer's live bundle fingerprint ever
differs from the pin (`key_changed`). The same gate applies to displaying
messages as verified.

## 2. Direction keys

For one conversation, ECDH agreement between either endpoint's private key
and the peer's public key yields the same 256-bit secret `S`. Keys are
derived with HKDF-SHA-256:

```
salt = 32 zero bytes
info = "relayview:v1:chat:" || chatId || ":dir:" || senderId || ">" || recipientId
key  = HKDF-derive(S, salt, info) -> AES-GCM-256
```

Because the direction is encoded in `info`, the two directions of a
conversation use independent keys. A cache keyed by
`(chatId, senderId, recipientId, peerFingerprint)` prevents rederivation;
a changed peer bundle can never silently reuse an old cached key.

## 3. Message envelope v1

### Authenticated header (AAD) — exact byte layout, 69 bytes

```
offset  len  field
0       1    version — always 0x01
1       16   chatId — UUID as raw bytes (dashes stripped)
17      16   senderId — UUID as raw bytes
33      16   messageId — client-generated stable message UUID, raw bytes
49      12   iv — the AES-GCM IV of this message
61      8    clientSentAt — sender clock, Unix ms, unsigned big-endian uint64
```

### Encryption

Per message: fresh random 96-bit IV (`crypto.getRandomValues`), plaintext
UTF-8 encoded, encrypted with AES-GCM-256 under the direction key with the
69-byte header as AAD. Any alteration of ciphertext, tag, **or any header
field** fails GCM verification — covered by the tamper fixture tests, which
must be rejected without acknowledgement.

### Wire format (JSON, binary fields standard base64)

```json
{
  "v": 1,
  "chatId": "uuid",
  "senderId": "uuid",
  "messageId": "uuid",
  "iv": "base64 (12 bytes)",
  "clientSentAt": 1732000000000,
  "ct": "base64 (ciphertext || 16-byte GCM tag)"
}
```

The relay's own acceptance timestamp is server-side metadata and is
deliberately NOT part of the authenticated header: the sender cannot
influence relay time, so the two clocks are kept strictly separate.

Structural validation rejects: wrong version, non-UUID ids, IV length ≠ 12,
empty or oversized ciphertext (> 64 KiB), non-safe-integer timestamps.
The relay additionally checks that the session user matches `senderId` and
belongs to the conversation. Retries reuse the identical `(messageId,
envelope)` pair and are deduplicated by the relay; conflicting reuse of a
message id is rejected with 409.

## 4. Documented limitations (for the report threat model)

- **No forward secrecy.** Static ECDH means compromise of an account's
  private key exposes the conversation history protected by it. X3DH +
  Double Ratchet is future work (see Signal specification references).
- **Key continuity.** If either side re-keys (new browser profile), prior
  ciphertexts become undecryptable and contacts must re-verify. This is a
  deliberate MVP simplification — no backups or multi-device support.
- **Endpoint trust.** A server that can change the JavaScript can change
  how the browser handles readable content; browser E2EE inherits this.
- **Erasure honesty.** Relay View reports the live queue. Removal from the
  queue does not imply physical erasure from backups, logs, or devices.
