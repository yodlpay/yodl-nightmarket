/**
 * A Privy to test against: a signing key, a key set and one user record.
 *
 * Privy is stubbed at `fetch`, not mocked at the module boundary, because the two
 * network hops *are* the design: an offline JWKS verification of the access token,
 * then a user lookup with the app secret. Stubbing lower would let a rewrite that
 * skips the verification keep passing.
 */

import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { vi } from 'vitest';

export const APP_ID = 'clfake0000000000000000000';
export const APP_SECRET = 'fake-privy-app-secret';
export const USER_ID = 'did:privy:cm3np4u9j001rc8b73seqmqqk';

export const JWKS_URL = `https://auth.privy.io/api/v1/apps/${APP_ID}/jwks.json`;
export const USER_URL = `https://api.privy.io/v1/users/${encodeURIComponent(USER_ID)}`;

export const privyEnv = { PRIVY_APP_ID: APP_ID, PRIVY_APP_SECRET: APP_SECRET };

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

// ES256 because that is the only algorithm Privy signs access tokens with.
const privy = await generateKeyPair('ES256', { extractable: true });
const publicJwk = {
  ...(await exportJWK(privy.publicKey)),
  kid: 'privy-test',
  alg: 'ES256',
  use: 'sig',
};

export const emailAccount = (address: string) => ({
  type: 'email',
  address,
  first_verified_at: 1674788927,
  latest_verified_at: 1674788927,
  verified_at: 1674788927,
});

export const walletAccount = (address: string, chainType = 'ethereum') => ({
  type: 'wallet',
  address,
  chain_type: chainType,
  wallet_client: 'privy',
  verified_at: 1674788927,
});

/**
 * Serves the key set and one user record, and 404s anything else — so a request to an
 * endpoint this code should not be making fails loudly. `linkedAccounts` is read on
 * every lookup, so a test can link a wallet halfway through.
 */
export function stubPrivy(
  linkedAccounts: unknown[],
  options: { userStatus?: number; jwksStatus?: number } = {},
) {
  const calls: { url: string; headers: Headers }[] = [];

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      calls.push({ url: href, headers: new Headers(init?.headers) });

      if (href === JWKS_URL) {
        return Response.json({ keys: [publicJwk] }, { status: options.jwksStatus ?? 200 });
      }
      if (href === USER_URL) {
        if (options.userStatus && options.userStatus !== 200) {
          return Response.json({ error: 'nope' }, { status: options.userStatus });
        }
        return Response.json({
          id: USER_ID,
          created_at: 1731974895,
          linked_accounts: linkedAccounts,
          has_accepted_terms: true,
          is_guest: false,
        });
      }
      return Response.json({ error: 'unexpected request' }, { status: 404 });
    }),
  );

  return calls;
}

/** A Privy access token, with everything overridable so each failure mode is one line. */
export async function accessToken(
  overrides: {
    key?: SigningKey;
    issuer?: string;
    audience?: string;
    subject?: string;
    expiresIn?: string;
  } = {},
) {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: 'privy-test' })
    .setIssuer(overrides.issuer ?? 'privy.io')
    .setAudience(overrides.audience ?? APP_ID)
    .setSubject(overrides.subject ?? USER_ID)
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? '1h')
    .sign(overrides.key ?? privy.privateKey);
}
