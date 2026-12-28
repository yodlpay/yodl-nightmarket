/**
 * The read side, plus the one write the app makes.
 *
 * `POST /v1/intents` is the write. It is what makes reconciliation possible at
 * all: without our own record of what we sent, a webhook is just a claim from the
 * internet that happens to carry our integration address.
 *
 * Every route here checks its caller first (`lib/access.ts`):
 *
 *   a wallet's own data          its user, or the operator
 *     POST /intents
 *     GET  /wallets/:address/payments
 *     GET  /payments/:chainId/:txHash
 *   the whole integration's      the operator
 *     GET  /payments
 *     GET  /payments/unmatched
 *     GET  /stats
 */

import { createIntentSchema, isSameAddress } from '@nightmarket/shared';
import { Hono } from 'hono';
import type { Access } from '../lib/access';
import type { PaymentStore } from '../lib/store';

export function paymentRoutes(store: PaymentStore, access: Access) {
  const app = new Hono();

  /**
   * Called when `<YodlPayment onPaymentDetails>` reports `submitted`. Fire-and-forget
   * on the client: a failure here costs the user nothing at the time, it only means
   * the eventual webhook won't have anything to match against, so the payment shows up
   * as `unmatched` rather than in their feed.
   *
   * What the checks below prove is who is claiming, and that nobody claimed it before
   * them. They don't prove that this wallet sent this transaction. Before you credit
   * anything of value on a `matched` payment, look the hash up on chain and compare
   * its sender.
   */
  app.post('/intents', async (c) => {
    const parsed = createIntentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid intent', detail: parsed.error.message }, 400);
    }

    const { chainId, txHash, wallet } = parsed.data;
    const refused = await access.refuseWallet(c, wallet);
    if (refused) return refused;

    // The first claim stands. The answer carries the record, so without this a claim
    // on somebody else's hash would be a way to read their payment.
    const claimedBy = store.get(chainId, txHash)?.wallet;
    if (claimedBy && !isSameAddress(claimedBy, wallet)) {
      return c.json({ error: 'This payment belongs to another wallet' }, 409);
    }

    const payment = store.recordIntent(parsed.data);
    console.log(`[intent] ${txHash} from ${wallet}`);
    return c.json({ ok: true, payment }, 201);
  });

  /** Deliveries we could not tie to anything our app did. Kept, and kept separate. */
  app.get('/payments/unmatched', (c) => {
    const refused = access.refuseNonOperator(c);
    if (refused) return refused;

    return c.json(
      store.list({
        attribution: 'unmatched',
        limit: numeric(c.req.query('limit')),
        cursor: c.req.query('cursor') ?? null,
      }),
    );
  });

  app.get('/payments', (c) => {
    const refused = access.refuseNonOperator(c);
    if (refused) return refused;

    return c.json(
      store.list({
        wallet: c.req.query('wallet'),
        attribution: 'matched',
        limit: numeric(c.req.query('limit')),
        cursor: c.req.query('cursor') ?? null,
      }),
    );
  });

  /**
   * One payment. The status screen polls this while a payment settles; what it is
   * waiting for is a webhook landing on the other route, not anything this one does.
   */
  app.get('/payments/:chainId/:txHash', async (c) => {
    const payment = store.get(c.req.param('chainId'), c.req.param('txHash'));

    const refused = await access.refuseWallet(c, payment?.wallet ?? null);
    // Somebody else's payment, an unmatched one and one we never heard of get the
    // same answer. None of them is this caller's to see.
    if (refused?.status === 403) return c.json({ error: 'Not found' }, 404);
    if (refused) return refused;

    return payment ? c.json(payment) : c.json({ error: 'Not found' }, 404);
  });

  /**
   * The app's activity feed. `matched` and `pending` only — a wallet's feed shows
   * what that wallet did, and an unmatched delivery is by definition not that.
   */
  app.get('/wallets/:address/payments', async (c) => {
    const wallet = c.req.param('address');
    const refused = await access.refuseWallet(c, wallet);
    if (refused) return refused;

    return c.json(
      store.list({
        wallet,
        limit: numeric(c.req.query('limit')),
        cursor: c.req.query('cursor') ?? null,
      }),
    );
  });

  app.get('/stats', (c) => access.refuseNonOperator(c) ?? c.json(store.stats()));

  return app;
}

function numeric(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
