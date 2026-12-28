/**
 * What the server will start with.
 *
 * The first case is the one a partner meets: `.env.example` as it is shipped, with
 * its empty optional keys. It reads the real file, so an optional key added there and
 * not marked `optional` in `env.ts` fails here and not on somebody's first run.
 */

import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadEnv } from '../src/env';
import { PaymentStore } from '../src/lib/store';

/** The `apps/api/.env` section, cut at the markers the way `setup:env` cuts it. */
function shippedApiEnv() {
  const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
  const section = example.split(/^# ==> /m).find((part) => part.startsWith('apps/api/.env'));
  if (!section) throw new Error('.env.example has no apps/api/.env section');
  return parseEnv(section);
}

describe('.env.example', () => {
  it('starts the server as shipped, with every capability off', async () => {
    const env = loadEnv({ ...shippedApiEnv(), NODE_ENV: 'test' });
    const app = createApp({ env, store: new PaymentStore(':memory:') });

    const health = await app.request('/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      capabilities: { kyc: false, emailAttestation: false },
    });
  });
});

describe('the example signing secret', () => {
  const OWN_SECRET = 'a-secret-only-this-integration-has';

  it.each([
    ['left unset', {}],
    ['copied from .env.example', shippedApiEnv()],
  ])('stops a production server when it is %s', (_, source) => {
    expect(() => loadEnv({ ...source, NODE_ENV: 'production' })).toThrow(
      /YODL_WEBHOOK_SIGNING_SECRET: still the public example/,
    );
  });

  it('is fine everywhere else, and production starts with a real one', () => {
    expect(() => loadEnv({ NODE_ENV: 'development' })).not.toThrow();
    expect(() => loadEnv({})).not.toThrow();
    expect(
      loadEnv({ NODE_ENV: 'production', YODL_WEBHOOK_SIGNING_SECRET: OWN_SECRET }),
    ).toMatchObject({ YODL_WEBHOOK_SIGNING_SECRET: OWN_SECRET });
  });
});

describe('optional keys', () => {
  it.each([
    'SUMSUB_APP_TOKEN',
    'SUMSUB_SECRET_KEY',
    'PRIVY_APP_ID',
    'PRIVY_APP_SECRET',
    'NIGHTMARKET_OPERATOR_KEY',
    'YODL_ATTESTATION_PRIVATE_KEY',
  ] as const)('reads an empty %s as unset', (key) => {
    expect(loadEnv({ [key]: '' })[key]).toBeUndefined();
  });

  it('still refuses a value that is wrong rather than empty', () => {
    expect(() => loadEnv({ SUMSUB_APP_TOKEN: 'prd:nope' })).toThrow(/sandbox token/);
    expect(() => loadEnv({ NIGHTMARKET_OPERATOR_KEY: 'admin' })).toThrow(/at least 32/);
  });

  it('refuses an empty signing secret rather than using the documented one', () => {
    expect(() => loadEnv({ YODL_WEBHOOK_SIGNING_SECRET: '' })).toThrow(
      /YODL_WEBHOOK_SIGNING_SECRET/,
    );
  });
});
