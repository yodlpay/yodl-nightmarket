/**
 * May this caller touch this wallet? — the check in front of every `/v1` route
 * that reads or writes somebody's data.
 *
 * Two kinds of caller get through, both on `Authorization: Bearer …`:
 *
 *  - **A signed-in user**, with a Privy access token. They may act for a wallet
 *    that Privy has linked to them, and for no other. The wallet in the URL or the
 *    body is a request, not evidence: it says which of *your* wallets you mean.
 *  - **The operator**, with `NIGHTMARKET_OPERATOR_KEY`. They may act for any wallet
 *    and read the integration-wide routes. That key is for the person running this
 *    backend, and it never goes in the app.
 *
 * With neither configured, nobody gets through. An unconfigured server that served
 * everyone would be the easier demo, and the wrong thing to copy.
 *
 * Each method returns the refusal to send, or `null` when the caller may go on:
 *
 *     const refused = await access.refuseWallet(c, wallet);
 *     if (refused) return refused;
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { canonicalId, isSameAddress } from '@nightmarket/shared';
import type { Context } from 'hono';
import { bearer, type PrivySessions, PrivyUnavailableError } from './privy';

export interface Access {
  /**
   * 401 without a valid credential, 403 for somebody else's wallet. A `null` wallet
   * belongs to no user, so only the operator passes.
   */
  refuseWallet(c: Context, wallet: string | null): Promise<Response | null>;
  /** For the integration-wide reads, which are not any one user's to see. */
  refuseNonOperator(c: Context): Response | null;
}

/**
 * How long a "yes, this is their wallet" is remembered. The payment screen polls
 * every two seconds, and each check would otherwise be a request to Privy. It is
 * also how long a wallet the user has unlinked keeps working.
 */
const OWNERSHIP_TTL_MS = 60_000;

export function createAccess({
  sessions,
  operatorKey,
}: {
  /** `null` when Privy isn't configured. */
  sessions: PrivySessions | null;
  operatorKey: string | undefined;
}): Access {
  // Only a yes is kept. A wallet created a moment ago has to work at once, so a no
  // is always asked again.
  const owned = new Map<string, number>();

  const isOperator = (c: Context): boolean => {
    const token = bearer(c.req.header('Authorization'));
    return token !== null && operatorKey !== undefined && isSameSecret(token, operatorKey);
  };

  const owns = async (sessions: PrivySessions, userId: string, wallet: string) => {
    const now = Date.now();
    for (const [key, expiresAt] of owned) if (expiresAt <= now) owned.delete(key);

    const key = `${userId} ${canonicalId(wallet)}`;
    if (owned.has(key)) return true;

    const user = await sessions.user(userId);
    if (!user?.wallets.some((linked) => isSameAddress(linked, wallet))) return false;
    owned.set(key, now + OWNERSHIP_TTL_MS);
    return true;
  };

  return {
    async refuseWallet(c, wallet) {
      if (isOperator(c)) return null;
      if (!sessions) {
        return c.json(
          { error: 'Sign-in is not configured: set PRIVY_APP_ID and PRIVY_APP_SECRET on the API' },
          501,
        );
      }

      try {
        const userId = await sessions.userId(c.req.header('Authorization'));
        if (!userId) return c.json({ error: 'Not signed in' }, 401);
        if (wallet && (await owns(sessions, userId, wallet))) return null;
        return c.json({ error: 'Not your wallet' }, 403);
      } catch (error) {
        // Still a refusal, but not a 401: a client that signs its user out on a 401
        // would sign everybody out whenever Privy is slow.
        if (!(error instanceof PrivyUnavailableError)) throw error;
        console.error(`[access] ${error.message}`);
        return c.json({ error: 'Could not check the session, try again' }, 503);
      }
    },

    refuseNonOperator(c) {
      return isOperator(c) ? null : c.json({ error: 'Operator key required' }, 401);
    },
  };
}

/** Constant time. Hashed first because `timingSafeEqual` throws on unequal lengths. */
function isSameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}
