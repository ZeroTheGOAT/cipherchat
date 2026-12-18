/**
 * Browser WebAuthn / Platform Authenticator (Biometric Login) helper.
 */

import { api } from './api.ts';
import type { SessionUser, WebAuthnCredentialInfo } from '@relayview/shared/types';

function toBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function isBiometricAvailable(): Promise<boolean> {
  try {
    if (typeof window === 'undefined' || !window.PublicKeyCredential) return false;
    if (typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') {
      return false;
    }
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export async function enrollBiometricCredential(
  label?: string,
): Promise<{ ok: true; credential: WebAuthnCredentialInfo } | { ok: false; error: string }> {
  if (!(await isBiometricAvailable())) {
    return { ok: false, error: 'biometrics_unavailable' };
  }
  const optsRes = await api.webauthnRegisterOptions();
  if (!optsRes.ok) return { ok: false, error: optsRes.error };

  const opts = optsRes.data;
  try {
    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge: fromBase64Url(opts.challenge),
        rp: opts.rp,
        user: {
          id: fromBase64Url(opts.user.id),
          name: opts.user.name,
          displayName: opts.user.displayName,
        },
        pubKeyCredParams: opts.pubKeyCredParams as PublicKeyCredentialParameters[],
        authenticatorSelection: opts.authenticatorSelection as AuthenticatorSelectionCriteria,
        timeout: opts.timeout,
        excludeCredentials: opts.excludeCredentials.map((c) => ({
          type: 'public-key' as const,
          id: fromBase64Url(c.id),
        })),
      },
    })) as PublicKeyCredential | null;

    if (!cred) return { ok: false, error: 'cancelled' };
    const response = cred.response as AuthenticatorAttestationResponse;
    const spki = typeof response.getPublicKey === 'function' ? response.getPublicKey() : null;
    const authData = typeof response.getAuthenticatorData === 'function' ? response.getAuthenticatorData() : null;
    if (!spki || !authData) {
      return { ok: false, error: 'browser_unsupported_webauthn_l2' };
    }
    const transports = typeof response.getTransports === 'function' ? response.getTransports() : [];

    const verifyRes = await api.webauthnRegisterVerify({
      credentialId: cred.id,
      clientDataJSON: toBase64Url(response.clientDataJSON),
      authenticatorData: toBase64Url(authData),
      publicKeySpki: toBase64Url(spki),
      transports,
      label: label?.trim() || 'Biometric Device',
    });
    if (!verifyRes.ok) return { ok: false, error: verifyRes.error };
    return { ok: true, credential: verifyRes.data.credential };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      return { ok: false, error: 'cancelled' };
    }
    return { ok: false, error: 'webauthn_failed' };
  }
}

export async function loginWithBiometrics(
  username: string,
): Promise<{ ok: true; user: SessionUser } | { ok: false; error: string }> {
  if (!(await isBiometricAvailable())) {
    return { ok: false, error: 'biometrics_unavailable' };
  }
  const optsRes = await api.webauthnLoginOptions(username);
  if (!optsRes.ok) return { ok: false, error: optsRes.error };
  const opts = optsRes.data;

  try {
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: fromBase64Url(opts.challenge),
        rpId: opts.rpId,
        timeout: opts.timeout,
        userVerification: opts.userVerification as UserVerificationRequirement,
        allowCredentials: opts.allowCredentials.map((c) => ({
          type: 'public-key' as const,
          id: fromBase64Url(c.id),
          ...(c.transports ? { transports: c.transports as AuthenticatorTransport[] } : {}),
        })),
      },
    })) as PublicKeyCredential | null;

    if (!cred) return { ok: false, error: 'cancelled' };
    const response = cred.response as AuthenticatorAssertionResponse;

    const verifyRes = await api.webauthnLoginVerify({
      credentialId: cred.id,
      clientDataJSON: toBase64Url(response.clientDataJSON),
      authenticatorData: toBase64Url(response.authenticatorData),
      signature: toBase64Url(response.signature),
    });
    if (!verifyRes.ok) return { ok: false, error: verifyRes.error };
    return { ok: true, user: verifyRes.data.user };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      return { ok: false, error: 'cancelled' };
    }
    return { ok: false, error: 'webauthn_failed' };
  }
}
