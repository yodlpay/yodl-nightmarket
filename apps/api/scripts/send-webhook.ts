/**
 * Replay a signed payment notification at the local server.
 *
 *   pnpm --filter @nightmarket/api exec tsx scripts/send-webhook.ts
 *   pnpm --filter @nightmarket/api exec tsx scripts/send-webhook.ts \
 *     0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd success 4
 *
 * The arguments are the transaction hash, the state and the version.
 *
 * Yodl signs the real ones; this signs a fake one with the same secret so the
 * whole path — signature, version gate, reconciliation — can be exercised without
 * a tunnel and without waiting for a payment to actually happen. It reads the same
 * `.env` as the server, because a delivery signed for another integration address or
 * with another secret is one the server is right to refuse.
 *
 * Send it for a hash the app has already posted an intent for and the record comes
 * out `matched`. Send it for a hash nobody claimed and it comes out `unmatched`,
 * which is the more instructive of the two.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/env';
import { signYodlDelivery } from '../src/lib/signature';

// Found from this file and not from the working directory, so it doesn't matter where
// the script is started. A variable that is already set wins, as it does for the server.
const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = loadEnv();
const API = process.env.API_URL ?? `http://localhost:${env.PORT}`;
const SECRET = env.YODL_WEBHOOK_SIGNING_SECRET;
const INTEGRATION = env.YODL_INTEGRATION_ADDRESS;

const txHash = process.argv[2] ?? `0x${'ab'.repeat(32)}`;
const state = process.argv[3] ?? 'success';
const version = Number(process.argv[4] ?? 1);

// Serialize once and sign *these* bytes — the same discipline the receiver needs.
// Re-stringifying before the fetch would produce a body the signature doesn't cover.
const body = JSON.stringify({
  integrationAddress: INTEGRATION,
  chainId: '8453',
  txHash,
  version,
  state,
  recipient: { title: 'Bánh Mì Cô Ba', subtitle: 'Vietcombank 0123' },
  invoice: {
    amount: '45000',
    currency: 'VND',
    settlementAmount: '1.72',
    settlementCurrency: 'USD',
  },
});

const signature = signYodlDelivery(body, SECRET, Math.floor(Date.now() / 1000));

const response = await fetch(`${API}/webhooks/yodl`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Yodl-Integration': INTEGRATION,
    'X-Yodl-Signature': signature,
  },
  body,
});

console.log(`${response.status} ${await response.text()}`);
