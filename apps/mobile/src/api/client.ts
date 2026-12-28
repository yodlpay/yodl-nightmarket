/**
 * Typed client for the Nightmarket API.
 *
 * Responses are parsed through the same Zod schemas the server validates against,
 * so a contract drift surfaces here as a parse error naming the field rather than
 * three screens later as `undefined is not an object`.
 *
 * Every call takes the caller's Privy access token, because the API answers a user
 * about their own wallets only. The token is passed in rather than read here: this
 * module is a plain one and `getAccessToken` is a hook's, so the hooks fetch it per
 * call and the client stays free of React and of Privy both.
 */

import type { CreateIntent, NightmarketPayment, PaymentPage } from '@nightmarket/shared';
import {
  errorSchema,
  nightmarketPaymentSchema,
  paymentPageSchema,
  routes,
} from '@nightmarket/shared';
import { env } from '~/env';
import { debug, redactToken } from '~/lib/log';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Long enough for a cold serverless start, short enough that a pull-to-refresh ends. */
const TIMEOUT_MS = 10_000;

/** `null` while Privy has no session. The API answers that with a 401, in words. */
type AccessToken = string | null;

async function request(path: string, token: AccessToken, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${env.apiUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (cause) {
    // The overwhelmingly common cause on a device is EXPO_PUBLIC_API_URL pointing
    // at localhost, which on a phone is the phone. Say so instead of "Network
    // request failed".
    throw new ApiError(
      0,
      `Can't reach the Nightmarket API at ${env.apiUrl}. On a physical device, ` +
        "localhost is the phone — set EXPO_PUBLIC_API_URL to your machine's LAN IP. " +
        `(${cause instanceof Error ? cause.message : String(cause)})`,
    );
  }

  if (!response.ok) {
    // The message ends up on screen, so it is the API's sentence and not its JSON.
    const body = errorSchema.safeParse(await response.json().catch(() => null));
    throw new ApiError(
      response.status,
      body.success ? body.data.error : `API responded ${response.status}`,
    );
  }

  return response.json();
}

export const api = {
  /**
   * Tell the backend we just sent a transaction, so the webhook that follows can
   * be reconciled against it.
   *
   * Called when `pay` hands over. Failure is not surfaced to the user: the
   * payment itself is already in flight and unaffected — the only consequence is
   * that the delivery arrives with nothing to match and lands as `unmatched`.
   */
  async recordIntent(input: CreateIntent, token: AccessToken): Promise<void> {
    await request(routes.intents, token, { method: 'POST', body: JSON.stringify(input) });
  },

  /**
   * One page of a wallet's payments.
   *
   * `cursor` is the `nextCursor` of the page before it, and it is opaque on
   * purpose — the backend's is the sort key of the last row, base64'd, which is
   * stable under inserts in a way an offset is not. A delivery landing while the
   * user scrolls shifts every offset by one and would show them a row twice;
   * it does not move a cursor.
   */
  async walletPayments(
    address: string,
    token: AccessToken,
    cursor?: string | null,
  ): Promise<PaymentPage> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    return paymentPageSchema.parse(
      await request(`${routes.walletPayments(address)}${query}`, token),
    );
  },

  /**
   * One payment, by the pair that identifies it everywhere else in the system.
   *
   * A miss is a 404 rather than a `null` body, so it arrives here as an
   * `ApiError` with `status === 404` — which is what lets the detail screen tell
   * "we have never heard of this" apart from "the backend is unreachable". The
   * two deserve different screens and the status code is the only thing that
   * separates them. Somebody else's payment is a 404 too.
   */
  async payment(chainId: string, txHash: string, token: AccessToken): Promise<NightmarketPayment> {
    return nightmarketPaymentSchema.parse(await request(routes.payment(chainId, txHash), token));
  },

  /**
   * Mint an email attestation so the user can skip Yodl's OTP during signup.
   *
   * The body names a wallet and nothing else. The email is not ours to propose —
   * the backend verifies the Privy access token on the `Authorization` header and
   * signs the address Privy has on file for whoever that token belongs to, if the
   * wallet is theirs.
   *
   * Returns `null` on any failure — a missing attestation is a normal outcome
   * that costs the user one extra screen, never an error worth interrupting a
   * signup flow for. The `signal` comes from Yodl and aborts on timeout, unmount
   * or session change; forwarding it is what keeps a slow mint from holding the
   * flow open past the 30-second budget.
   */
  async emailAttestation(
    walletAddress: string,
    accessToken: string,
    signal: AbortSignal,
  ): Promise<{ token: string; email?: string } | null> {
    const url = `${env.apiUrl}${routes.emailAttestation}`;
    debug('attest', `POST ${url}`, { walletAddress, accessToken: redactToken(accessToken) });

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ walletAddress }),
        signal,
      });

      if (!response.ok) {
        // 404 is the backend saying "I have no verified email for this wallet",
        // which is a normal decline, not a fault. Anything else is worth seeing.
        const body = await response.text().catch(() => '');
        debug('attest', `declined — HTTP ${response.status}`, body.slice(0, 200));
        return null;
      }

      const result = (await response.json()) as { token: string; email?: string };
      debug('attest', 'minted', {
        token: redactToken(result.token),
        email: result.email ?? '(none)',
      });
      return result;
    } catch (cause) {
      // Yodl aborts this on its own 30s budget, on unmount, and on session
      // change — all expected, and all land here looking like a failure.
      const aborted = signal.aborted;
      debug('attest', aborted ? 'aborted by Yodl' : 'request failed', String(cause));
      return null;
    }
  },
};
