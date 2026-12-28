/**
 * Who is calling? — the Privy session behind a request.
 *
 * Everything the API does for a user rests on this file's answer to two questions:
 * who holds this request, and what does Privy know about them? The request body is
 * not evidence for either, and nothing here reads it.
 *
 * Two round trips, because Privy splits the two facts:
 *
 *  1. **Who.** The `Authorization: Bearer …` header carries a Privy access token —
 *    an ES256 JWT with `iss: privy.io`, `aud` equal to our app id, and `sub` set to
 *    the user's Privy DID. It is verified offline against the JWKS Privy publishes
 *    for the app, so a forged or expired token never reaches step 2 and a valid one
 *    costs no network call after the key set is cached.
 *  2. **What.** The access token deliberately carries neither an email nor a wallet —
 *    its six claims are `sid`, `sub`, `iss`, `aud`, `iat`, `exp` and nothing else. So
 *    both come from the user record, read with the app secret over HTTP Basic. That
 *    is the only copy of either that this process will ever trust.
 *
 * https://docs.privy.io/authentication/user-authentication/access-tokens
 * https://docs.privy.io/api-reference/users/get
 *
 * A caller we can't vouch for is `null`. Not being able to ask is a
 * `PrivyUnavailableError`, because the two deserve different answers: the first
 * caller should sign in, and the second should try again.
 */

import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { z } from 'zod';

/** The token issuer, for every Privy app. */
const ISSUER = 'privy.io';

/** Privy signs access tokens with ES256 only. Pinned so `alg` is never negotiable. */
const ALGORITHMS = ['ES256'];

/** The public key set, per app. Not the same host as the user API. */
const jwksUrl = (appId: string) => new URL(`https://auth.privy.io/api/v1/apps/${appId}/jwks.json`);

/** The user API. `api.privy.io/api/v1/...` is a dead path — the live one has no `/api`. */
const userUrl = (userId: string) => `https://api.privy.io/v1/users/${encodeURIComponent(userId)}`;

/**
 * Short. Yodl gives an email attestation 30 seconds and this is one of two hops
 * inside it; a Privy that is thinking for longer than this has already lost us the
 * fast path, and waiting it out only delays the OTP the user is going to take anyway.
 */
const USER_FETCH_TIMEOUT_MS = 5_000;

/**
 * The slice of the user record we care about.
 *
 * Loose, and `nullish` rather than `optional`, on purpose: Privy adds account types and
 * fields without warning. One account in a shape we don't know must not turn into a
 * refusal for the whole user.
 */
const privyUserSchema = z.looseObject({
  linked_accounts: z
    .array(
      z.looseObject({
        type: z.string(),
        address: z.string().nullish(),
        verified_at: z.number().nullish(),
      }),
    )
    .default([]),
});

export interface PrivyConfig {
  /** Public identifier. Doubles as the token `aud` and as the JWKS path segment. */
  appId: string;
  /** HTTP Basic password for api.privy.io. Server-side only. */
  appSecret: string;
}

export interface PrivyUser {
  /** The first email Privy has verified, or `null` for an SMS, passkey or OAuth sign-in. */
  email: string | null;
  /** Every wallet linked to the user, EVM and Solana, embedded and external. */
  wallets: string[];
}

export interface PrivySessions {
  /**
   * The signed-in user's Privy DID, or `null` without a valid access token.
   *
   * Takes the raw `Authorization` header and nothing else, so there is no parameter
   * through which a claim from the request body could leak in.
   */
  userId(authorization: string | undefined): Promise<string | null>;
  /** What Privy has on file for a verified DID. `null` if the user no longer exists. */
  user(userId: string): Promise<PrivyUser | null>;
}

/** Privy couldn't be asked. Says nothing about whether the caller is genuine. */
export class PrivyUnavailableError extends Error {
  override readonly name = 'PrivyUnavailableError';
}

/**
 * The jose errors that mean "couldn't read the key set" and not "bad token".
 * `ERR_JOSE_GENERIC` is what jose throws for a key set that answers with an error.
 */
const JWKS_FAILURES = new Set(['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID']);

export function privySessions({ appId, appSecret }: PrivyConfig): PrivySessions {
  // Built once, so the key set is fetched at most once per cooldown window rather
  // than per request.
  const jwks = createRemoteJWKSet(jwksUrl(appId));
  const basic = Buffer.from(`${appId}:${appSecret}`, 'utf8').toString('base64');

  return {
    async userId(authorization) {
      const accessToken = bearer(authorization);
      if (!accessToken) return null;

      try {
        const { payload } = await jwtVerify(accessToken, jwks, {
          algorithms: ALGORITHMS,
          issuer: ISSUER,
          audience: appId,
        });
        return payload.sub ?? null;
      } catch (cause) {
        if (!(cause instanceof errors.JOSEError) || JWKS_FAILURES.has(cause.code)) {
          throw new PrivyUnavailableError(`could not read Privy's key set — ${reason(cause)}`);
        }
        console.log(`[privy] access token did not verify — ${reason(cause)}`);
        return null;
      }
    },

    async user(userId) {
      let body: unknown;
      try {
        const response = await fetch(userUrl(userId), {
          headers: { Authorization: `Basic ${basic}`, 'privy-app-id': appId },
          signal: AbortSignal.timeout(USER_FETCH_TIMEOUT_MS),
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        body = await response.json();
      } catch (cause) {
        throw new PrivyUnavailableError(`could not read ${userId} from Privy — ${reason(cause)}`);
      }

      const parsed = privyUserSchema.safeParse(body);
      if (!parsed.success) {
        throw new PrivyUnavailableError(`unrecognised user record — ${parsed.error.message}`);
      }
      const accounts = parsed.data.linked_accounts;

      return {
        // Privy only ever links an email after its own code check, so `verified_at`
        // being present is the fact we are relaying. Requiring it rather than assuming
        // it is what keeps this honest if that ever stops being true: an account we
        // cannot see a verification date for is one we decline to vouch for.
        email:
          accounts.find(
            (account) =>
              account.type === 'email' &&
              account.address &&
              typeof account.verified_at === 'number',
          )?.address ?? null,
        wallets: accounts.flatMap((account) =>
          account.type === 'wallet' && account.address ? [account.address] : [],
        ),
      };
    },
  };
}

/** `Bearer <token>`, case-insensitively, or nothing. */
export function bearer(authorization: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? '');
  return match?.[1] ?? null;
}

function reason(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
