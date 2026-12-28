/**
 * The Hono app, as a factory.
 *
 * Nothing here reads `process.env` or opens a file — the caller passes an `Env`
 * and a hydrated store. That is what lets `test/` exercise real routes against a
 * `:memory:` store with a pinned clock, without a server ever listening.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import type { Env } from './env';
import { createAccess } from './lib/access';
import { AttestationSigner } from './lib/attestation';
import { privySessions } from './lib/privy';
import type { PaymentStore } from './lib/store';
import { SumsubKycClient } from './lib/sumsub';
import { attestationRoutes, jwksRoute } from './routes/attestation';
import { kycRoutes } from './routes/kyc';
import { paymentRoutes } from './routes/payments';
import { webhookRoutes } from './routes/webhook';

export interface AppDeps {
  env: Env;
  store: PaymentStore;
}

export function createApp({ env, store }: AppDeps) {
  // An optional capability. Absent config disables the route rather than failing at
  // boot — a demo backend should start with nothing but a port.
  const signer = env.YODL_ATTESTATION_PRIVATE_KEY
    ? new AttestationSigner({
        privateKeyPem: env.YODL_ATTESTATION_PRIVATE_KEY,
        kid: env.YODL_ATTESTATION_KID,
        integrationAddress: env.YODL_INTEGRATION_ADDRESS,
      })
    : null;

  // Same optional-capability contract: no Sumsub sandbox credentials, no donor
  // KYC — the /v1/kyc routes answer 501 instead of the server refusing to boot.
  const sumsub =
    env.SUMSUB_APP_TOKEN && env.SUMSUB_SECRET_KEY
      ? new SumsubKycClient({
          appToken: env.SUMSUB_APP_TOKEN,
          baseUrl: env.SUMSUB_API_BASE_URL,
          levelName: env.SUMSUB_LEVEL_NAME,
          secretKey: env.SUMSUB_SECRET_KEY,
          shareForClientId: env.SUMSUB_SHARE_FOR_CLIENT_ID,
        })
      : null;

  /**
   * Who is calling. Same rule as the signer: unset credentials switch sign-in off
   * rather than stopping the boot, and then the routes that need a user refuse
   * everyone but the operator. See `lib/access.ts`.
   */
  const sessions =
    env.PRIVY_APP_ID && env.PRIVY_APP_SECRET
      ? privySessions({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET })
      : null;
  const access = createAccess({ sessions, operatorKey: env.NIGHTMARKET_OPERATOR_KEY });

  const app = new Hono();

  if (env.NODE_ENV !== 'test') app.use('*', logger());

  /**
   * Wide-open CORS, because in development the app is served from a rotating
   * Metro origin and, on a device, from no web origin at all. It gives nothing away:
   * every credential here travels in a header the caller has to set, so another site
   * has no session to borrow. That stops being true the day you add a session cookie,
   * so narrow this to your own origins before then.
   */
  app.use('*', cors({ origin: '*', allowHeaders: ['Content-Type', 'Authorization'] }));

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'nightmarket-api',
      integrationAddress: env.YODL_INTEGRATION_ADDRESS,
      payments: store.size,
      capabilities: {
        webhooks: true,
        kyc: sumsub !== null,
        emailAttestation: signer !== null && sessions !== null,
      },
    }),
  );

  app.route('/webhooks', webhookRoutes(env, store));
  app.route('/v1', paymentRoutes(store, access));
  app.route('/v1/kyc', kycRoutes(sumsub, access));
  app.route('/v1/attestations', attestationRoutes({ signer, sessions }));
  app.route('/.well-known', jwksRoute(signer));

  app.notFound((c) => c.json({ error: 'Not found' }, 404));

  app.onError((error, c) => {
    console.error('[api] unhandled error:', error);
    return c.json({ error: 'Internal error' }, 500);
  });

  return app;
}
