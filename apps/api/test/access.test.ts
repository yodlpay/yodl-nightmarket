/**
 * Who may call what.
 *
 * The table below is the whole policy: every `/v1` route that touches somebody's
 * data, and the answer each kind of caller gets. A new route belongs in it.
 */

import { SOLANA_CHAIN_ID } from '@nightmarket/shared';
import { generateKeyPair } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { loadEnv } from '../src/env';
import { PaymentStore } from '../src/lib/store';
import { accessToken, privyEnv, stubPrivy, USER_URL, walletAccount } from './privyStub';

const OPERATOR_KEY = 'test-operator-key-of-at-least-32-chars';

/** Checksummed, the form Privy stores. The app may send either casing. */
const MINE = '0x3DAF84b3f09A0E2092302F7560888dBc0952b7B7';
const MY_SOLANA = 'VFK2c8MFRLomFqJyGewoidHUYKGLkYrhpBPC9Nh1Yky';
const THEIRS = '0x000000000000000000000000000000000000dEaD';

const MY_TX = `0x${'11'.repeat(32)}`;
const THEIR_TX = `0x${'22'.repeat(32)}`;
const UNMATCHED_TX = `0x${'33'.repeat(32)}`;
const NEW_TX = `0x${'44'.repeat(32)}`;
const MY_SIGNATURE =
  'DyXZZCSiBREJ8YZ5cULd7PVdKpbkhHvHJ7otbJmLJajJtRsyq1irMMqKimYeKvRmZ8Sc2qWLhKjYR4ekM8RSzkV';

let store: PaymentStore;

beforeEach(() => {
  store = new PaymentStore(':memory:');
  store.recordIntent({ chainId: '8453', txHash: MY_TX, wallet: MINE });
  store.recordIntent({ chainId: '8453', txHash: THEIR_TX, wallet: THEIRS });
  store.applyDelivery({
    integrationAddress: THEIRS,
    chainId: '8453',
    txHash: UNMATCHED_TX,
    version: 1,
    state: 'success',
    recipient: { title: 'Kiosko 24h', subtitle: null },
    invoice: null,
  });
});
afterEach(() => vi.unstubAllGlobals());

const build = (overrides: Record<string, string> = {}) =>
  createApp({
    env: loadEnv({ NODE_ENV: 'test', NIGHTMARKET_OPERATOR_KEY: OPERATOR_KEY, ...overrides }),
    store,
  });

interface Call {
  method?: string;
  path: string;
  body?: unknown;
}

const send = (app: ReturnType<typeof createApp>, call: Call, token?: string) =>
  app.request(call.path, {
    method: call.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(call.body ? { body: JSON.stringify(call.body) } : {}),
  });

const intent = (txHash: string, wallet: string, chainId = '8453'): Call => ({
  method: 'POST',
  path: '/v1/intents',
  body: { chainId, txHash, wallet },
});

/** `kyc` is configured in these so that a refusal is about the caller and not a 501. */
const sumsubEnv = { SUMSUB_APP_TOKEN: 'sbx:test', SUMSUB_SECRET_KEY: 'test' };

const walletRoutes: { name: string; mine: Call; theirs: Call; refusal: number }[] = [
  {
    name: 'POST /v1/intents',
    mine: intent(NEW_TX, MINE),
    theirs: intent(NEW_TX, THEIRS),
    refusal: 403,
  },
  {
    name: 'GET /v1/wallets/:address/payments',
    mine: { path: `/v1/wallets/${MINE}/payments` },
    theirs: { path: `/v1/wallets/${THEIRS}/payments` },
    refusal: 403,
  },
  {
    name: 'GET /v1/payments/:chainId/:txHash',
    mine: { path: `/v1/payments/8453/${MY_TX}` },
    theirs: { path: `/v1/payments/8453/${THEIR_TX}` },
    // Not 403: that would confirm the payment exists.
    refusal: 404,
  },
];

const kycRoutes: { name: string; theirs: Call }[] = [
  { name: 'GET /v1/kyc/:wallet', theirs: { path: `/v1/kyc/${THEIRS}` } },
  {
    name: 'POST /v1/kyc/:wallet/simulate',
    theirs: { method: 'POST', path: `/v1/kyc/${THEIRS}/simulate` },
  },
  {
    name: 'POST /v1/kyc/:wallet/share-token',
    theirs: { method: 'POST', path: `/v1/kyc/${THEIRS}/share-token` },
  },
];

const operatorRoutes = ['/v1/stats', '/v1/payments', '/v1/payments/unmatched'];

describe.each(walletRoutes)('$name', ({ mine, theirs, refusal }) => {
  it('serves the wallet of the signed-in user', async () => {
    stubPrivy([walletAccount(MINE)]);
    const response = await send(build(privyEnv), mine, await accessToken());
    expect(response.ok).toBe(true);
  });

  it("refuses somebody else's wallet", async () => {
    stubPrivy([walletAccount(MINE)]);
    const response = await send(build(privyEnv), theirs, await accessToken());
    expect(response.status).toBe(refusal);
    expect(Object.keys((await response.json()) as object)).toEqual(['error']);
  });

  it('refuses a request without a session', async () => {
    const calls = stubPrivy([walletAccount(MINE)]);
    expect((await send(build(privyEnv), mine)).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('refuses a token Privy did not sign', async () => {
    stubPrivy([walletAccount(MINE)]);
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const forged = await accessToken({ key: privateKey });
    expect((await send(build(privyEnv), mine, forged)).status).toBe(401);
  });

  it('serves nobody but the operator when Privy is not configured', async () => {
    stubPrivy([walletAccount(MINE)]);
    const app = build();
    expect((await send(app, mine)).status).toBe(501);
    expect((await send(app, mine, await accessToken())).status).toBe(501);
    expect((await send(app, mine, OPERATOR_KEY)).ok).toBe(true);
  });

  it('answers 503, not 401, when Privy cannot be asked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubPrivy([walletAccount(MINE)], { userStatus: 500 });
    expect((await send(build(privyEnv), mine, await accessToken())).status).toBe(503);
    stubPrivy([walletAccount(MINE)], { jwksStatus: 500 });
    expect((await send(build(privyEnv), mine, await accessToken())).status).toBe(503);
  });
});

describe.each(kycRoutes)('$name', ({ theirs }) => {
  it("refuses somebody else's wallet, before Sumsub hears about it", async () => {
    const calls = stubPrivy([walletAccount(MINE)]);
    const app = build({ ...privyEnv, ...sumsubEnv });
    expect((await send(app, theirs, await accessToken())).status).toBe(403);
    expect(calls.map((call) => call.url).filter((url) => url.includes('sumsub'))).toEqual([]);
  });

  it('refuses a request without a session', async () => {
    const calls = stubPrivy([walletAccount(MINE)]);
    expect((await send(build({ ...privyEnv, ...sumsubEnv }), theirs)).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe.each(operatorRoutes)('GET %s', (path) => {
  it('is for the operator, and not for a signed-in user', async () => {
    stubPrivy([walletAccount(MINE)]);
    const app = build(privyEnv);
    expect((await send(app, { path })).status).toBe(401);
    expect((await send(app, { path }, await accessToken())).status).toBe(401);
    expect((await send(app, { path }, `${OPERATOR_KEY}x`)).status).toBe(401);
    expect((await send(app, { path }, OPERATOR_KEY)).status).toBe(200);
  });

  it('is closed when no operator key is set', async () => {
    const app = build({ NIGHTMARKET_OPERATOR_KEY: '' });
    expect((await send(app, { path }, 'undefined')).status).toBe(401);
  });
});

describe('claiming a payment', () => {
  it("refuses a hash another wallet has claimed, and doesn't show it", async () => {
    // The answer to an intent carries the record, so this would otherwise read a
    // stranger's payment through the one route that writes.
    stubPrivy([walletAccount(MINE)]);
    const response = await send(build(privyEnv), intent(THEIR_TX, MINE), await accessToken());

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This payment belongs to another wallet' });
    expect(store.get('8453', THEIR_TX)?.wallet).toBe(THEIRS.toLowerCase());
  });

  it('accepts the same claim twice, because the app may retry', async () => {
    stubPrivy([walletAccount(MINE)]);
    const app = build(privyEnv);
    const again = intent(MY_TX, MINE.toLowerCase());
    expect((await send(app, again, await accessToken())).status).toBe(201);
  });

  it('takes a Solana wallet of the same user', async () => {
    stubPrivy([walletAccount(MINE), walletAccount(MY_SOLANA, 'solana')]);
    const claim = intent(MY_SIGNATURE, MY_SOLANA, SOLANA_CHAIN_ID);
    expect((await send(build(privyEnv), claim, await accessToken())).status).toBe(201);
  });
});

describe('an unmatched payment', () => {
  it('looks the same to a user as one that does not exist', async () => {
    stubPrivy([walletAccount(MINE)]);
    const app = build(privyEnv);
    const token = await accessToken();
    const unmatched = await send(app, { path: `/v1/payments/8453/${UNMATCHED_TX}` }, token);
    const unknown = await send(app, { path: `/v1/payments/8453/${NEW_TX}` }, token);

    expect([unmatched.status, await unmatched.text()]).toEqual([
      unknown.status,
      await unknown.text(),
    ]);
    expect(unknown.status).toBe(404);
  });
});

describe('asking Privy', () => {
  const feed = { path: `/v1/wallets/${MINE}/payments` };
  const lookups = (calls: { url: string }[]) => calls.filter((call) => call.url === USER_URL);

  afterEach(() => vi.useRealTimers());

  it('remembers whose wallet it is, for a minute', async () => {
    // The payment screen polls every two seconds.
    vi.useFakeTimers({ toFake: ['Date'] });
    const linked = [walletAccount(MINE)];
    const calls = stubPrivy(linked);
    const app = build(privyEnv);
    const token = await accessToken();

    await send(app, feed, token);
    await send(app, feed, token);
    expect(lookups(calls)).toHaveLength(1);

    // Unlinked: the old answer runs out, and the new one is a no.
    linked.length = 0;
    vi.setSystemTime(Date.now() + 61_000);
    expect((await send(app, feed, token)).status).toBe(403);
  });

  it('reads past an account with empty fields', async () => {
    // One odd account we have no interest in must not cost the user their feed.
    stubPrivy([{ type: 'passkey', address: null, verified_at: null }, walletAccount(MINE)]);
    expect((await send(build(privyEnv), feed, await accessToken())).status).toBe(200);
  });

  it('never remembers a no, so a wallet made a moment ago works at once', async () => {
    const linked: unknown[] = [];
    stubPrivy(linked);
    const app = build(privyEnv);
    const token = await accessToken();

    expect((await send(app, feed, token)).status).toBe(403);
    linked.push(walletAccount(MINE));
    expect((await send(app, feed, token)).status).toBe(200);
  });
});
