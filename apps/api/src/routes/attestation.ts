/**
 * `POST /v1/attestations/email` and the JWKS document that lets Yodl verify it.
 *
 * https://docs.yodl.me/integrations/email-attestation
 *
 * ── What gets signed ──────────────────────────────────────────────────────────
 *
 * The token says "this wallet belongs to this email", so both halves have to be
 * true of the caller, and both come from their Privy user record:
 *
 *  - **The email is never the client's to name.** The body once carried a
 *    `claimedEmail` that got signed as-is, so any caller could assert any email for
 *    any wallet and skip the OTP that exists to prevent exactly that.
 *  - **The wallet has to be the caller's.** The body names one, because a user can
 *    have several and Yodl is registering one of them. It is checked against the
 *    wallets Privy has linked to this user. Without that check, a signed-in user
 *    could have their own email attested for a wallet that isn't theirs.
 *
 * One thing this demo still does not do, and a production integration would:
 * rate-limit minting per session.
 *
 * Returning 404 is a first-class outcome, not a failure — `fetchEmailAttestation`
 * treats it as "no attestation available" and the user verifies by OTP as usual.
 * Which is why every decline here is a quiet 404 rather than a 401 or a 500: an
 * unset signing key, unset Privy credentials, a missing or bad token, somebody
 * else's wallet, and a user with no email linked all cost exactly one extra screen.
 */

import { attestationRequestSchema, isSameAddress } from '@nightmarket/shared';
import { Hono } from 'hono';
import type { AttestationSigner } from '../lib/attestation';
import { type PrivySessions, PrivyUnavailableError, type PrivyUser } from '../lib/privy';

export interface AttestationRouteOptions {
  signer: AttestationSigner | null;
  /**
   * `null` → the route declines everything. There is deliberately no fallback: the
   * only one that needs no configuration is trusting the client, and shipping that is
   * how the first bug above got written.
   */
  sessions: PrivySessions | null;
}

export function attestationRoutes({ signer, sessions }: AttestationRouteOptions) {
  const app = new Hono();

  app.post('/email', async (c) => {
    if (!signer) {
      console.log('[attest] declined: no signer — YODL_ATTESTATION_PRIVATE_KEY is unset');
      return c.json({ error: 'Attestation not configured' }, 404);
    }

    if (!sessions) {
      console.log('[attest] declined: no caller authentication — PRIVY_APP_ID/SECRET are unset');
      return c.json({ error: 'Attestation not configured' }, 404);
    }

    const parsed = attestationRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      console.log('[attest] declined: invalid request body —', parsed.error.message);
      return c.json({ error: 'Invalid request', detail: parsed.error.message }, 400);
    }

    const { walletAddress } = parsed.data;
    const user = await sessionUser(sessions, c.req.header('Authorization'));
    if (!user) {
      console.log(`[attest] declined: no signed-in user on the request for ${walletAddress}`);
      return c.json({ error: 'No verified email for this wallet' }, 404);
    }
    if (!user.wallets.some((wallet) => isSameAddress(wallet, walletAddress))) {
      console.log(`[attest] declined: ${walletAddress} is not a wallet of the signed-in user`);
      return c.json({ error: 'No verified email for this wallet' }, 404);
    }
    if (!user.email) {
      // Not a fault. SMS, passkey and OAuth sign-ins have no email to attest.
      console.log(`[attest] declined: no verified email for ${walletAddress}`);
      return c.json({ error: 'No verified email for this wallet' }, 404);
    }

    const token = await signer.mint(walletAddress, user.email);
    // Minting is not acceptance. Yodl can still fall back to the OTP — the
    // integration not being cleared for attestation, the email already belonging
    // to another Yodl account (`email_taken`), a spent `jti`, an expired window.
    // Its own logs name the reason; ours only prove we produced a token.
    console.log(`[attest] minted for ${walletAddress} <${user.email}>`);
    return c.json({ token, email: user.email });
  });

  return app;
}

/**
 * The caller's Privy user, or `null`. An outage at Privy is a decline here too: the
 * user is in the middle of signing up, and the OTP still works.
 */
async function sessionUser(
  sessions: PrivySessions,
  authorization: string | undefined,
): Promise<PrivyUser | null> {
  try {
    const userId = await sessions.userId(authorization);
    return userId ? await sessions.user(userId) : null;
  } catch (error) {
    if (!(error instanceof PrivyUnavailableError)) throw error;
    console.log(`[attest] ${error.message}`);
    return null;
  }
}

/** `GET /.well-known/jwks.json` — where Yodl fetches our public key. HTTPS in production. */
export function jwksRoute(signer: AttestationSigner | null) {
  const app = new Hono();
  app.get('/jwks.json', async (c) => {
    if (!signer) return c.json({ keys: [] });
    // Yodl caches the set and handles kid rotation; a short cache is plenty.
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(await signer.jwks());
  });
  return app;
}
