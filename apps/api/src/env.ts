/**
 * Environment, read once and validated once.
 *
 * https://docs.yodl.me/integrations/overview
 */

import { isAddress, zeroAddress } from 'viem';
import { z } from 'zod';

/**
 * A key that switches a capability on when it has a value.
 *
 * `.env.example` ships these as `KEY=`, which reaches `process.env` as an empty
 * string and not as a missing key. Both mean "not configured", so both read as
 * `undefined`. Only the keys wrapped in this get that treatment: an empty
 * `YODL_WEBHOOK_SIGNING_SECRET` is a mistake, and falling back to its default
 * would hide it.
 */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/**
 * The signing secret from the worked example in Yodl's docs. It lets the README's fake
 * delivery work with no setup, and anyone can read it, so anyone can sign with it.
 */
const EXAMPLE_SIGNING_SECRET = 'integration-example-secret';

const envFields = z.object({
  PORT: z.coerce.number().int().positive().default(8787),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /** Lowercased on read: Yodl lowercases it in the payload and the header. */
  YODL_INTEGRATION_ADDRESS: z
    .string()
    // `strict: false` accepts either casing — an operator pasting the checksummed
    // form from Yodl's dashboard is pasting the right address, and the transform
    // below is what settles which form we hold.
    .refine(
      (value) => isAddress(value, { strict: false }),
      'YODL_INTEGRATION_ADDRESS must be a 0x address',
    )
    .transform((value) => value.toLowerCase())
    .default(zeroAddress),

  /** HMAC key for `X-Yodl-Signature`. The default is refused in production, below. */
  YODL_WEBHOOK_SIGNING_SECRET: z.string().min(1).default(EXAMPLE_SIGNING_SECRET),

  /**
   * Ed25519 private key for email attestation, base64-encoded PKCS#8 PEM.
   * Absent → the attestation route is off and returns 404.
   *
   * Base64 because a PEM is multi-line and `.env` files disagree about newlines:
   * Node's `--env-file` parser keeps `\n` as a literal backslash-n rather than
   * unescaping it, so the obvious "escape the newlines" encoding yields a key
   * that fails to import with a message about ASN.1 rather than about quoting.
   * One line of base64 has no such ambiguity in any parser.
   *
   * A raw PEM is still accepted, for a deployment whose secret store hands one
   * over intact.
   */
  YODL_ATTESTATION_PRIVATE_KEY: z
    .string()
    .optional()
    .transform((value) => {
      if (!value) return undefined;
      if (value.includes('-----BEGIN')) return value;
      return Buffer.from(value, 'base64').toString('utf8');
    })
    .refine((value) => value === undefined || value.includes('-----BEGIN PRIVATE KEY-----'), {
      message:
        'YODL_ATTESTATION_PRIVATE_KEY must be a PKCS#8 PEM, or that PEM base64-encoded. ' +
        'Regenerate with: pnpm --filter @nightmarket/api keygen',
    }),
  YODL_ATTESTATION_KID: z.string().default('nightmarket-dev'),

  /**
   * Sumsub sandbox credentials for the Reusable-KYC donor role: Nightmarket's
   * users KYC against *our* Sumsub tenant, and `/v1/kyc/:wallet/share-token`
   * mints the token that lets Yodl's tenant copy that verification instead of
   * re-verifying. Either one absent → the /v1/kyc routes answer 501.
   *
   * Sandbox tokens only (`sbx:`), enforced. Two things here belong nowhere near
   * a production tenant: the simulate route fabricates approvals, and a demo
   * backend has no business holding keys that can mint share tokens for real
   * identities.
   */
  SUMSUB_APP_TOKEN: optional(
    z.string().startsWith('sbx:', 'SUMSUB_APP_TOKEN must be a sandbox token (sbx:...)'),
  ),
  SUMSUB_SECRET_KEY: optional(z.string()),
  /** The donor verification level applicants are created against. */
  SUMSUB_LEVEL_NAME: z.string().default('id-and-liveness'),
  SUMSUB_API_BASE_URL: z.string().url().default('https://api.sumsub.com'),
  /** The recipient Sumsub clientId share tokens are minted for — Yodl's tenant. */
  SUMSUB_SHARE_FOR_CLIENT_ID: z.string().default('yodlpay.com'),

  /**
   * Privy, server side — who the API believes the caller is.
   *
   * The app id is the same public identifier the app ships as
   * `EXPO_PUBLIC_PRIVY_APP_ID`; it is the `aud` of every access token Privy
   * issues for this app, and it names the JWKS the tokens are signed against.
   * The app secret is the one credential here that is genuinely secret — it is
   * HTTP Basic against api.privy.io and it can read every user in the app, so it
   * lives only in this process and never in the bundle.
   *
   * Either one absent → nobody can sign in here. The server still starts, and the
   * routes that belong to a user answer 501 instead of serving everyone. The
   * attestation route declines with a 404, which costs the user one OTP screen
   * rather than breaking signup.
   */
  PRIVY_APP_ID: optional(z.string()),
  PRIVY_APP_SECRET: optional(z.string()),

  /**
   * The key for whoever runs this backend, sent as `Authorization: Bearer …`.
   *
   * It opens the integration-wide reads (`/v1/stats`, `/v1/payments`) that no app
   * user should see, and it may act for any wallet, which is how the README's
   * `curl` walkthrough works without a signed-in user. `setup:env` generates one.
   * It must never reach the app. Absent → no request is treated as the operator's.
   */
  NIGHTMARKET_OPERATOR_KEY: optional(
    z.string().min(32, 'NIGHTMARKET_OPERATOR_KEY must be at least 32 characters'),
  ),

  /** Where the payment store is persisted. Set to `:memory:` to disable. */
  NIGHTMARKET_DATA_FILE: z.string().default('.data/store.json'),

  /** `1` seeds a few stalls' worth of payments so the app has something to show. */
  NIGHTMARKET_SEED: z
    .string()
    .default('0')
    .transform((value) => value === '1' || value.toLowerCase() === 'true'),
});

/**
 * Whether the secret was left unset or copied from `.env.example`, a production server
 * holding it would accept a payment notification from anybody. So it doesn't start.
 */
const envSchema = envFields.refine(
  (env) =>
    env.NODE_ENV !== 'production' || env.YODL_WEBHOOK_SIGNING_SECRET !== EXAMPLE_SIGNING_SECRET,
  {
    path: ['YODL_WEBHOOK_SIGNING_SECRET'],
    message: "still the public example from Yodl's docs. Set your own in production",
  },
);

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${issues}`);
  }
  return parsed.data;
}
