# Nightmarket

A demo of the [Yodl](https://docs.yodl.me) React Native SDK: scan a merchant QR
anywhere Yodl is live, pay with whatever token you happen to be holding, and watch
the payment turn up in your own backend's ledger seconds later.

It is a pnpm monorepo with two applications:

| | |
| --- | --- |
| **`apps/mobile`** | Expo (SDK 57) scanner — opens straight onto a viewfinder, Privy embedded EVM and Solana wallets, the three Yodl hosted surfaces |
| **`apps/api`** | Hono REST API — receives Yodl's signed payment webhooks, reconciles them, serves the app's feed |

and two shared packages:

| | |
| --- | --- |
| **`packages/theme`** | The Nightmarket design system — one palette, used for the app chrome *and* handed to Yodl's hosted UI |
| **`packages/shared`** | The contract between the two apps: Zod schemas for Yodl's payloads, the API's response shapes, formatters |

---

## The app is the scanner

After sign-in the app opens directly onto a live viewfinder. There is no home
screen behind it — Nightmarket is a thing you hold up to a printed code, and every
tap between launch and a live camera is a tap spent in front of someone waiting to
be paid.

```
sign-in ──▶ (market)/index ──scan──▶ pay ──success──▶ back to the scanner
              │  the camera            YodlPayment
              │
              ├─ wallet chip ─▶ activity   wallet · ledger · history · sign out
              ├─ ◎ ───────────▶ onboard    YodlSignup
              └─ ▤ ───────────▶ dashboard  YodlDashboard
```

Everything else hangs off that one screen and returns to it:

- **Torch**, because the markets this targets are open after dark.
- **Scan from an image** (`scanFromURLAsync`) — merchant codes circulate as
  screenshots, and a scanner that can only see through the lens sends the user off
  to print something.
- **Rejections are loud.** A camera that silently ignores a QR is
  indistinguishable from one that isn't focusing, so a non-Yodl code says so and
  re-arms after a beat.
- **The camera unmounts on blur.** Expo Router keeps the screen mounted under the
  payment WebView; without that it would keep running — and holding the OS camera
  indicator on — while the user enters an amount.

---

## The idea worth stealing

Most payment-SDK demos stop at "the payment succeeded". This one goes one step
further, because the Yodl docs contain a warning that is easy to read past:

> A payment's integration address is written into its on-chain metadata by whoever
> builds the payment, so **anyone can claim yours**. A notification means some
> payment *claimed* your integration address. It does not mean the payment came
> from your app.

So a signed webhook is authentic — the HMAC proves Yodl sent it — and still not
proof of your sale. Reconciling it requires a second, independent record of what
your own app actually did.

Nightmarket keeps one. The moment `<YodlPayment onPaymentDetails>` reports
`submitted`, the app posts the hash to its own backend as an **intent**. (Not
`onTransactionSent`: with some wallets the first hash it gives you is a token
approval, and it never fires for a Solana payment.) When the webhook for that hash
arrives, the API joins the two on `chainId:txHash`:

```
intent + delivery  →  matched      your user, your payment — safe to show
intent alone       →  pending      sent, no matching notification so far
delivery alone     →  unmatched    named your integration, no intent has that hash
```

An `unmatched` delivery can be someone else naming your integration. It can also be
yours, because two kinds of payment from your own app never reach `matched`:

- **A payment that crossed chains.** The app reports the hash it sent, on the source
  chain, and the notification carries the destination one. The backend ends up with
  a `pending` record and an `unmatched` one for the same payment. To join them in
  your own backend, compare your hash with `source.txHash` from the [Payments
  API](https://docs.yodl.me/integrations/payments-api).
- **A payment delivered on Solana.** It carries no integration address, so Yodl
  sends no notification for it. It stays `pending`.

A wallet's activity feed shows its `matched` and `pending` payments. `unmatched` is
kept and counted in `/v1/stats`, and never shown to a user.

---

## Running it

### 0. Prerequisites

- Node ≥ 22, pnpm ≥ 10
- A [Privy](https://dashboard.privy.io) app **and app client** — a mobile app needs
  both; login fails confusingly with only the app id
- A Yodl integration address ([how to get one](https://docs.yodl.me/integrations/onboarding))
- **Android:** Android Studio, a JDK (17 works), and an emulator or device.
  Set `ANDROID_HOME` — the Gradle wrapper is vendored, so a separate Gradle isn't needed.
- **iOS:** Xcode, and therefore macOS. `expo run:ios` has no Linux or Windows path;
  on those, Android is the only local target.

> **Expo Go will not work.** The Yodl SDK renders its hosted UI in
> `react-native-webview` and Privy ships native modules; neither exists in Expo Go,
> which produces a crash or a blank screen rather than a useful error. You need a
> development build — `expo run:ios` / `expo run:android` below do that for you.

### 1. Install

```bash
pnpm install
```

### 2. Configure

```bash
pnpm run setup:env
```

There is **one** `.env.example`, at the repo root, split into per-app sections by
`# ==>` markers. The script turns it into `apps/api/.env` and
`apps/mobile/.env` — comments and all — and fills in everything a machine can work
out:

- an **Ed25519 attestation keypair**, base64-encoded onto one line
- an **operator key**, which lets you call the API with `curl` without being a user
  of the app
- your **LAN address** in `EXPO_PUBLIC_API_URL`, since `localhost` on a phone is
  the phone
- the **integration address**, propagated to both files — if those two disagree,
  every webhook is rejected as addressed elsewhere and no payment ever reaches the
  feed
- the **Privy app id**, propagated the same way once you have supplied it, so run the
  script again after you fill it in — if those two disagree, every access token the
  app sends fails the API's audience check and every user looks signed out

Re-running is safe and useful: it never overwrites a value you typed, and it
**adopts keys added to the example since you set up** — appending them with their
comments rather than leaving you to discover the omission at boot. That is what
makes a single example worth keeping in step with, and it's why the two apps don't
carry `.env.example` files of their own; one integration address documented in two
places is one that drifts.

It then prints what's left, which is:

| | |
| --- | --- |
| `EXPO_PUBLIC_PRIVY_APP_ID`, `EXPO_PUBLIC_PRIVY_CLIENT_ID` | [dashboard.privy.io](https://dashboard.privy.io) → your app → **Clients**. You need both — the client is what authorises a non-web platform |
| `PRIVY_APP_SECRET` | [dashboard.privy.io](https://dashboard.privy.io) → your app → **App settings** → Basics. Server-side only. The API starts without it, but it can't tell one user from another: the app's activity feed gets a 501, and signup falls back to the emailed code |
| `YODL_INTEGRATION_ADDRESS` | defaults to the sample address from Yodl's docs so the local webhook replay works; replace it in **both** files with yours |

The backend needs none of these to start.

> `pnpm setup` (no `:env`) is a **built-in pnpm command** that edits your shell
> profile. Use `pnpm run setup:env`.

### 3. Run

**Terminal 1 — the backend.** It binds `0.0.0.0`, not localhost, because the thing
that talks to it is a phone.

```bash
pnpm dev:api        # http://localhost:8787
```

**Terminal 2 — the app.** The first run compiles a native dev client and installs
it; expect several minutes and a lot of Gradle. Later runs reuse it.

```bash
pnpm --filter @nightmarket/mobile android    # or: ios, on macOS
```

That command also starts Metro. Once the client is installed, `pnpm dev:mobile`
is enough on its own — you only need `run:android` again after changing something
native (a config plugin, a permission, a new package with native code).

The API seeds itself with a few night-market stalls on first boot
(`NIGHTMARKET_SEED=1`), so the feed has something in it before a real payment ever
happens.

If the app can't reach the API, it says so on screen with the URL it tried. On an
emulator `10.0.2.2` is the host's localhost; on a physical device you need the LAN
address `setup:env` wrote, and the host firewall has to allow the port.

---

## Exercising the backend without a payment

Yodl signs the real deliveries. `send-webhook.ts` signs a fake one with the same
secret, so the whole path — signature, version gate, reconciliation — can be run
without a tunnel. With the API running in another terminal:

```bash
cd apps/api

TX=0xabababababababababababababababababababababababababababababababab
WALLET=0x000000000000000000000000000000000000c0de
KEY=$(grep '^NIGHTMARKET_OPERATOR_KEY=' .env | cut -d= -f2)

# A delivery nobody claimed → lands as `unmatched`
pnpm exec tsx scripts/send-webhook.ts $TX

# Claim it, as the app would on `submitted` → upgrades to `matched`
curl -X POST localhost:8787/v1/intents \
  -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"chainId":"8453","txHash":"'$TX'","wallet":"'$WALLET'"}'

# Replay the same version → dropped, and still answered 200
pnpm exec tsx scripts/send-webhook.ts $TX success 1

curl -s localhost:8787/v1/stats -H "authorization: Bearer $KEY"
```

The app sends its user's Privy access token where `curl` sends the operator key.
To run this a second time, change a digit of `TX`: the API remembers the first one.

Answering `200` to a replay is deliberate: Yodl records any non-2xx as a delivery
failure, and a duplicate is not a failure — we already knew.

---

## What each piece is doing

### The webhook (`apps/api/src/routes/webhook.ts`)

Five gates, in an order that is not arbitrary:

1. **Read the raw body first**, before anything parses it. The signature covers the
   exact bytes that arrived, and `JSON.stringify(parsed)` is not those bytes — key
   order alone is enough to break it.
2. **Route by `X-Yodl-Integration`, don't trust it.** It exists so an endpoint
   serving several integrations can select the right signing secret *before*
   verifying. It is an unauthenticated hint.
3. **Verify** — HMAC-SHA256 over `"<t>.<raw body>"`, compared in constant time,
   inside a freshness window. All three matter: without constant time the signature
   is recoverable byte by byte, and without the window a captured delivery replays
   forever.
4. **Then parse.**
5. **Then version-gate.** Deliveries are unordered and repeat; a snapshot is applied
   only if its `version` is strictly greater than the stored one.

The verifier is pinned against [the worked example in the Yodl
docs](https://docs.yodl.me/integrations/notifications#worked-example) rather than
against itself — a round-trip test would pass just as happily with the wrong
signed-string construction on both ends.

`YODL_WEBHOOK_SIGNING_SECRET` starts out as the secret from that same example, so the
walkthrough above needs no setup. Anyone can read it, and so anyone can sign with it.
With `NODE_ENV=production` the server refuses to start until you set your own. Many
hosts set `NODE_ENV` for you, but check that yours does.

### Who may call what (`apps/api/src/lib/access.ts`)

The server is on the network, so every `/v1` route that touches somebody's data asks
who is calling before it answers:

| Route | Who gets an answer |
| --- | --- |
| `POST /v1/intents`, `GET /v1/wallets/:address/payments`, `GET /v1/payments/:chainId/:txHash`, `/v1/kyc/:wallet/*` | the user whose wallet it is, or the operator |
| `GET /v1/stats`, `GET /v1/payments`, `GET /v1/payments/unmatched` | the operator |
| `POST /v1/attestations/email` | the user whose wallet it is |

A **user** sends a Privy access token. `lib/privy.ts` verifies it offline, then reads
which wallets Privy has linked to that user. The wallet in the URL or the body is
checked against that list and is never proof on its own.

The **operator** is whoever runs the backend, and sends `NIGHTMARKET_OPERATOR_KEY`.
It opens every wallet, so it stays on the server and never goes in the app.

Without `PRIVY_APP_ID` and `PRIVY_APP_SECRET` the server still starts, and the first
row answers 501 to everyone but the operator. Serving everyone instead would make a
nicer demo and a bad thing to copy.

This proves who is claiming a payment, and the first claim on a hash stands. It
doesn't prove that their wallet sent it. Before you credit anything of value, look the
hash up on chain and compare the sender.

### The theme (`packages/theme`)

One palette, two consumers. The React Native chrome reads it directly; the hosted
Yodl UI — which lives in a WebView the app cannot style — gets the same values as a
[`YodlTheme`](https://docs.yodl.me/sdk/react-native/theming). The handoff from the
scan screen into Yodl's payment screen shouldn't look like a handoff.

Note what `packages/theme/src/yodl.ts` does *not* set: `brandText`, `brandButton`
and `brandButtonText`. The hosted runtime derives all three from `brandSurface` by
contrast, and overriding them by hand can only lower the contrast it would have
picked.

### The wallet bridge (`apps/mobile/src/wallet/useWallet.ts`)

Yodl wants a provider, an address and a chain id, and is emphatic that the last two
must be *live* values — it pushes `accountsChanged` and `chainChanged` into the
hosted UI as they change, so a stale `chainId` leaves the payment on the wrong
chain. Privy exposes the provider through an async `getProvider()` and the chain id
only over RPC, so this hook is the glue, subscribing to the provider's own events
rather than polling.

Nobody creates a wallet by hand. `config.embedded.ethereum.createOnLogin` on
`PrivyProvider` (root layout) provisions one as part of logging in — Privy's
default is `off`, and leaving it there cost a full-screen "Create my wallet" gate
in the scanner, a step with no decision in it. The hook keeps a one-shot backstop
for a session that was already signed in before that setting existed, guarded on
`getUserEmbeddedEthereumWallet(user)` — the same check Privy's own provisioning
runs, and the one that cannot race it.

### The Solana wallet (`apps/mobile/src/wallet/useSolanaWallet.ts`)

Every user has a Privy embedded Solana wallet beside the EVM one, provisioned the
same way: `config.embedded.solana.createOnLogin: 'users-without-wallets'` on
`PrivyProvider`, which Privy applies per chain, plus the same one-shot backstop
for an older session. The backstop waits for the EVM wallet, because Privy
creates the Solana one against it.

`YodlHost` hands it to Yodl beside the EVM wallet:

```tsx
<YodlProvider sdk={sdk} provider={yodlProvider} address={address} chainId={chainId}
  solana={solana ?? undefined}>
```

`solana` is `{ address, signer }`: the base58 address, verbatim, and a signer
that works on bytes, `signTransaction(bytes) → bytes` and
`signMessage(bytes) → 64-byte signature`. Privy's provider works on base64
strings, so the hook adapts it in one small function. `signMessage` is Privy's
`signMessage` with base64 on both sides. `signTransaction` signs the
transaction's message bytes the same way and writes the signature into the
wallet's slot, which is how Privy's own `signTransaction` works. That avoids
`@solana/web3.js`; the encoding comes from `@scure/base`, which Privy already
depends on. The signer is memoised per wallet, because `<YodlProvider>` compares
it by identity.

Given both wallets, Yodl signs the payer in with the EVM one and either one can
pay. The dashboard and signup surfaces get both. The payment surface doesn't: the
payer picks one on the scanner, and `pay` hands Yodl only that one
(`<YodlHost payFrom>`).

The choice lives on the scanner's wallet strip. "Paying from Base ⌄" opens a
Pay from sheet with one row per wallet, its address and its USDC balance (the
shape Family and Cash App use), and the balance half of the strip still goes to
Activity. The choice is remembered (`src/wallet/usePayFrom.ts`, in SecureStore)
and Base is the default, so a scan never asks. Yodl signs in with the wallet it
is given, so the two choices are two Yodl accounts: paying from Solana signs the
Solana wallet in with Sign In With Solana, and email attestation, which is for an
EVM address, gives way to the email code.

`supportedChainIds` stays in `createYodlSdk`, since an EVM wallet can be passed,
and the app passes no `tokenlist`, so Yodl's default list (Solana USDC, USDT and
SOL included) applies.

A payment from the Solana wallet is recorded as an intent like any other, with
`chainId: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"` and the base58 signature as
`txHash`. It then stays `pending`: Yodl sends no notification for a payment delivered
on Solana, and one that is delivered on an EVM chain is notified under its
destination hash. To follow one to the end, an app has to stay on `<YodlPayment>`
and read `onPaymentDetails`. This one leaves at `submitted`.

Base58 is case-sensitive, so `canonicalId` in `@nightmarket/shared` lowercases `0x`
identifiers only, and the intent schema checks a Solana signature with
`@yodlpay/tokenlists`, the same check Yodl's backend runs.

### Email attestation (`apps/api/src/lib/attestation.ts`)

Optional, and off until Yodl enables it per integration. Our backend already
verified the user's email (Privy's OTP is how they signed in), so it mints a
short-lived Ed25519 JWT asserting that and the user skips Yodl's own OTP.

`pnpm run setup:env` generates the keypair; `pnpm --filter @nightmarket/api keygen`
rotates it. The key lives in `.env` as base64 rather than as an escaped PEM,
because Node's `--env-file` parser leaves `\n` as a literal backslash-n and the
resulting key fails to import with a message about ASN.1 rather than about
quoting.

`sub` is the **wallet**, not the email — that is what makes the token a binding
rather than two loose attributes, and it is the part people get wrong first.

Neither half of that binding is the app's to assert. The mobile client posts a wallet
address and a `Authorization: Bearer <Privy access token>` header and nothing else;
`apps/api/src/lib/privy.ts` verifies that token offline against the JWKS Privy
publishes for the app, then reads the email and the wallets Privy has on file for
whoever the token belongs to.

- **The email** comes from that record. Signing one the client sent would let any
  caller assert any address for any wallet and skip the very OTP this is bypassing,
  so there is no code path that can — the request schema does not name an email and
  the session lookup has no parameter to receive one.
- **The wallet** has to be in that record. Otherwise a signed-in user could have their
  own email attested for a wallet that isn't theirs.

`PRIVY_APP_ID` and `PRIVY_APP_SECRET` are what make that possible. Unset, the route
declines every request with a 404, which the app hands to the SDK as "no attestation
available" and the user takes the ordinary OTP. So does a user who signed in by SMS,
passkey or OAuth and has no email linked at all — a decline is a first-class outcome
here, not a failure.

---

## Layout

```
.env.example    the only one — setup:env splits it into apps/*/.env
scripts/
  setup-env.mjs seeds both .env files from it; safe to re-run
apps/
  api/          Hono · webhook receiver, reconciliation, feed, attestation signer
    src/routes/ webhook.ts  payments.ts  attestation.ts  kyc.ts
    src/lib/    access.ts  privy.ts  signature.ts  store.ts  decimal.ts
                attestation.ts  sumsub.ts  seed.ts
    scripts/    send-webhook.ts  generate-keypair.ts
    test/       incl. Yodl's pinned signature vector, and who may call each route
  mobile/       Expo · expo-router
    app/        _layout  index  sign-in
                (market)/index      ← the scanner; the app
                (market)/pay        ← YodlPayment
                (market)/activity   ← wallet · ledger · history · sign out
                (market)/{onboard,dashboard}
    src/        ui/  api/  wallet/  yodl/
    scripts/    make-icons.py — the app icon, as geometry rather than a binary
packages/
  theme/        palette · tokens · the YodlTheme built from them
  shared/       Yodl payload schemas · API contract · formatters
```

## Commands

| | |
| --- | --- |
| `pnpm run setup:env` | create and fill both `.env` files; safe to re-run |
| `pnpm dev` | everything, via Turbo |
| `pnpm dev:api` / `pnpm dev:mobile` | one at a time |
| `pnpm typecheck` | all four workspaces |
| `pnpm test` | the API's and the app's test suites |
| `pnpm lint` / `pnpm format` | Biome |

---

## A few decisions, and why

**Amounts are strings, everywhere.** Yodl sends them as strings and the docs say
plainly not to parse them into a float and back. A VND invoice is routinely seven
digits. `apps/api/src/lib/decimal.ts` sums them through viem's
`parseUnits`/`formatUnits` on a scale taken from the widest fraction present, so
nothing rounds on the way in and nothing is a float on the way out.

**viem is the vocabulary for anything on-chain, in all three workspaces.** Not
just the balance read it was originally added for: chain names and explorer URLs
come from `viem/chains` (`packages/shared/src/chains.ts`) rather than two tables
kept by hand, `isAddress`/`isHash` validate what the API accepts, `isAddressEqual`
is how a wallet's feed is matched, `getAddress` is what checksums an address
before it is shown or sent to, and `hexToNumber` reads the `eth_chainId` reply.

The list of supported chains lives in `@nightmarket/shared` and is viem's chain
records, which is what feeds both Privy's `supportedChains` and the Yodl SDK's
`supportedChainIds`. Those were two separate literals with a comment on each
asking the reader to keep them in sync; a disagreement is a payment that dies at
the chain-switch step.

**TanStack Query owns every read in the app.** The feed, one payment and the
on-chain balance all go through it — there is no second loading machine anywhere.
It replaced a hand-rolled `useResource` (four pieces of state, a three-mode loader,
a rule about which failures may blank a screen), which two files had to share a type
to keep from drifting apart.

Each read is one hook — `useFeed`, `usePayment`, `useBalance` — sitting next to
the function it calls, with its key and its query function written together in the
options object. No wrapper: `useQuery` and `useInfiniteQuery` are called directly.

`staleTime` is zero, deliberately: every number here is money that can change
while the user is looking away, and the cached value's job is to stay on screen
*during* a refetch rather than to save one. Reads are never retried — `request()`
already spends a 10s timeout, and the payment detail screen reads a 404 as an
answer rather than as a fault.

**Nothing refetches on screen focus.** There was a `useRefreshOnFocus` wrapped
around every read, and it needed two rules nobody could infer from the call site:
skip the first focus (it coincides with mount, where the query is already
fetching) and honour `enabled` by hand, because `refetch()` doesn't — a
disconnected wallet asked for `/v1/wallets/undefined/payments` on every focus.
Both were bugs found after the fact, which is what a hand-rolled refetch policy
costs. What keeps screens current instead: mount (`staleTime` 0, and most
navigation here is a mount), `AppState` → `focusManager` for app foreground,
pull-to-refresh, and `invalidateWalletData()` at the two moments the app knows
the server changed — an intent recorded, and a watched payment reaching a state
it will never leave. Invalidation refetches precisely when there is something
new, rather than on every navigation in case there might be.

**The SDK is created at launch, in the root layout.** `isPaymentQr` answers
from a catalogue of payment codes that `createYodlSdk` starts reading, and says
no to every code until that read lands. So `app/_layout.tsx` imports
`~/yodl/sdk` for its side effect, and both the scanner and `pay` wait on
`waitForPaymentQrSupport()` before they turn a code away.

**`node-linker=hoisted`.** Metro does not follow pnpm's default symlinked layout
reliably. `.npmrc` and `metro.config.js` are two halves of the same decision.

**`browser` is an active Metro condition.** Privy depends on `jose`, whose exports
map offers `browser` before `import`. Without it Metro takes jose's *Node* build,
which opens with `import * as crypto from 'crypto'`, and the bundle dies with
"Unable to resolve module crypto" several layers from anything this repo wrote.

**`packages/*` ship TypeScript source, no build step.** Metro hot-reloads a palette
edit straight into the running app. The one place that costs something is
`app.config.ts`, which Node loads directly and which therefore keeps two hex values
written by hand — both for native surfaces painted before any JavaScript runs.

---

## Reference

- [Yodl React Native SDK](https://docs.yodl.me/sdk/react-native/) · [quickstart](https://docs.yodl.me/sdk/react-native/quickstart) · [Solana wallet](https://docs.yodl.me/sdk/react-native/solana) · [theming](https://docs.yodl.me/sdk/react-native/theming) · [troubleshooting](https://docs.yodl.me/sdk/react-native/troubleshooting)
- [Payment notifications](https://docs.yodl.me/integrations/notifications) · [Payments API](https://docs.yodl.me/integrations/payments-api) · [Email attestation](https://docs.yodl.me/integrations/email-attestation)
- [Privy React Native](https://docs.privy.io/basics/react-native/quickstart) · [Expo monorepos](https://docs.expo.dev/guides/monorepos/)

## License

[Business Source License 1.1](./LICENSE.md) © Yodl Verein, the same as the Yodl SDK. You
can copy and change this code, and run it anywhere that isn't production. Production use
needs Yodl's approval. Each version becomes MIT four years after its first public
release.
