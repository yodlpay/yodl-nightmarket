/**
 * What the wallet can actually spend, read straight off the chain.
 *
 * There is no balance anywhere in the Nightmarket backend. `/v1/stats` returns
 * integration-wide aggregates and `/v1/wallets/:address/payments` returns
 * history; neither is this wallet's money. The alternative to this file was a
 * `/v1/wallets/:address/balance` endpoint, and it was rejected for a specific
 * reason rather than for effort: it puts an RPC dependency and a node key into a
 * backend that currently has neither, in order to serve a number the device is
 * already holding a provider for. Privy's EIP-1193 provider *is* an RPC
 * transport, and `viem` is already in the bundle.
 *
 * The read is USDC on Base, plus USDC in the Solana wallet once there is one.
 * USDC is the token because it is what Yodl settles into, so "spendable" and
 * "USDC balance" are the same claim here — and calling it anything broader would
 * be a portfolio valuation, which this app has no business computing.
 *
 * **Base and Solana, and nothing else.** Those are the two wallets the payer
 * pays from: Yodl offers either one at checkout, so USDC in either is money the
 * user can spend here. The EVM wallet can still be switched to Ethereum or
 * Arbitrum mid-payment, because `SUPPORTED_CHAIN_IDS` allows it and Yodl needs
 * it, and this number does not follow it there — counting whichever EVM chain
 * happened to be current would make the same wallet report different balances
 * depending on where its last payment settled. A wallet parked elsewhere reads
 * "Balance unavailable", which is true, rather than a confident figure for the
 * wrong ledger.
 *
 * The Solana read is one JSON-RPC call over `fetch`: the USDC token accounts the
 * wallet owns, summed. Privy's Solana provider only signs, and a Solana client
 * library for one read would be the heaviest line in this file.
 *
 * **Nothing in this file parses an amount into a `number`.** `balanceOf` returns
 * a `bigint`, `formatUnits` turns it into a decimal string, and `formatAmount`
 * takes a string. The float round trip the shared formatters ban would be a
 * silent corruption here for exactly the same reason it is on an invoice.
 *
 * Zero is decided from the `bigint`, never from the formatted string. A wallet
 * holding 0.00004 USDC formats to "$0.00" and is not empty, and offering someone
 * a contextual "Top up" because a rounding rule made their balance look like
 * nothing is the kind of thing that gets noticed once and never trusted again.
 *
 * **A zero balance and an unreadable one must never render the same.** A chain
 * with no USDC address in the map below throws rather than returning zero, so
 * the card shows "—" and "Balance unavailable" instead of a confident "$0.00"
 * for money that might well be there. The same goes for the sum: if either read
 * fails the total is unavailable, because Base alone under "Spendable" would be
 * a confident figure that leaves money out.
 */

import { chainFor, chainName, formatAmount, SOLANA_CHAIN_ID } from '@nightmarket/shared';
import { useQuery } from '@tanstack/react-query';
import type { EIP1193Provider } from '@yodlpay/react-native';
import { createPublicClient, custom, erc20Abi, formatUnits, getAddress } from 'viem';
import { base } from 'viem/chains';
import { env } from '~/env';

/**
 * This read's key, as a function so the prefix and the full key are one
 * definition — `invalidateWalletData` in `api/hooks.ts` names the prefix when a
 * payment settles, and this file names the whole thing.
 */
export const BALANCE_KEY = (chainId?: number | string | null, address?: string | null) =>
  chainId === undefined ? (['balance'] as const) : (['balance', chainId, address] as const);

/**
 * The one chain "Spendable" is counted on.
 *
 * Exported because the top-up screen names it in copy, and a screen that invites
 * money onto a chain this file does not count is the specific bug worth spending
 * an export to prevent.
 */
export const BALANCE_CHAIN_ID = base.id;

/**
 * Canonical USDC on Base — Circle's native issuance, not a bridged variant.
 *
 * A map with one entry rather than a bare constant, because the lookup below is
 * what turns "the wallet is on some other chain" into a thrown error instead of
 * a silent read against the wrong address. Adding a chain here is the whole
 * change required to count it; see the header for why there is only one.
 */
const USDC: Record<number, `0x${string}`> = {
  [BALANCE_CHAIN_ID]: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
};

/**
 * Circle's USDC mint on Solana. Written out rather than taken from
 * `SOLANA_TOKENS`: that lives in `@yodlpay/tokenlists`' `/tokens` entry, which
 * loads Ajv at import — the start-up cost `packages/shared` imports `/chains`
 * to avoid.
 */
const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/** The same bound `api/client.ts` puts on every request. */
const SOLANA_RPC_TIMEOUT_MS = 10_000;

/** USDC is six decimals on both. Not read from the chain: that would be a second call. */
const USDC_DECIMALS = 6;

export interface Balance {
  /** Already formatted for display — "$24.10". Never a number, at any point. */
  amount: string;
  /** Read from the `bigint`, so a rounded-to-nothing balance is not "empty". */
  isZero: boolean;
  /** What was counted, for the card's sub-line. */
  token: string;
}

/**
 * A query like any other, refetched on focus like every other read in the app.
 *
 * It reads from a wallet provider rather than from our API, and that is the only
 * difference: the screen consuming it asks the same four questions — first load,
 * pull, failure, value — and answering them with a second hand-rolled loading
 * machine beside the library was exactly how the two drifted apart before.
 *
 * Never polled. A balance cannot change while the user is staring at it — it
 * changes when they pay — so this is re-read on the events that mean money moved:
 * a mount, the app coming back to the foreground, a pull, and the settlement
 * invalidation in `api/hooks.ts`. A timer would spend battery to learn nothing.
 *
 * The key is the address and the chain, not the provider. A provider object that
 * is recreated on render would otherwise evict a perfectly good balance for the
 * same wallet on every render; the chain id *is* in the key, because a wallet
 * switched to Arbitrum has a different answer — "unavailable" — and it must not
 * be served Base's number from cache.
 *
 * Two queries, one per wallet, under the same `balance` prefix, so the
 * settlement invalidation and a pull refresh reach both. Each caches its own
 * `bigint` and the sum is formatted here, on the way out.
 *
 * A wallet passed as `null` is left out of the sum rather than waited for: the
 * Activity card counts both, and the scanner counts only the one that pays.
 * Both queries read the same cache, so asking for one wallet costs no call.
 */
export function useBalance(
  evmWallet: {
    provider: EIP1193Provider | null;
    address: string | null;
    chainId: number | null;
  } | null,
  solanaAddress: string | null,
) {
  const { provider = null, address = null, chainId = null } = evmWallet ?? {};

  const evm = useQuery({
    queryKey: BALANCE_KEY(chainId, address),
    queryFn: async (): Promise<bigint> => {
      // `enabled` below is what actually guarantees these three; this line is
      // what tells the compiler, and it costs less than three assertions.
      if (!provider || !address || chainId === null) throw new Error('Wallet not connected');

      const token = USDC[chainId];
      // The chain record is viem's, via the shared registry, rather than a
      // second one-entry map kept beside `USDC`. `USDC` is what decides whether
      // we count this chain; `chainFor` only says what the chain *is*.
      const chain = chainFor(chainId);
      // Not "no contract found" — USDC exists on the other chains and we are
      // choosing not to count it. Say which, so the log reads as a decision.
      if (!token || !chain) {
        throw new Error(`Spendable is counted on Base. This wallet is on ${chainName(chainId)}.`);
      }

      // `custom(provider)` rather than an HTTP transport: the wallet's own provider
      // is already pointed at the chain the wallet is on, so there is no node URL
      // to configure and no way for the two to drift apart mid-payment.
      const client = createPublicClient({ chain, transport: custom(provider) });

      return client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'balanceOf',
        // `getAddress` rather than a cast to `0x${string}`. The cast asserted a
        // shape nobody had checked; this validates it, and a wallet address that
        // is not one fails here with a viem error naming the value instead of at
        // the RPC with a decoding error naming nothing.
        args: [getAddress(address)],
      });
    },
    enabled: provider !== null && address !== null && chainId !== null,
  });

  const solana = useQuery({
    queryKey: BALANCE_KEY(SOLANA_CHAIN_ID, solanaAddress),
    queryFn: ({ signal }) => {
      if (!solanaAddress) throw new Error('Wallet not connected');
      return readSolanaUsdc(solanaAddress, signal);
    },
    enabled: solanaAddress !== null,
  });

  // A wallet still connecting is in the sum and waited for; one left out isn't.
  const reads = [...(evmWallet ? [evm] : []), ...(solanaAddress ? [solana] : [])];
  const units =
    reads.length > 0 && reads.every((read) => read.data !== undefined)
      ? reads.reduce((sum, read) => sum + (read.data ?? 0n), 0n)
      : undefined;

  return {
    data:
      units === undefined
        ? undefined
        : ({
            amount: formatAmount(formatUnits(units, USDC_DECIMALS), 'USD'),
            isZero: units === 0n,
            token: 'USDC',
          } satisfies Balance),
    error: reads.find((read) => read.error)?.error ?? null,
    isRefetching: reads.some((read) => read.isRefetching),
    refetch: () => Promise.all(reads.map((read) => read.refetch())),
  };
}

/**
 * The wallet's USDC on Solana, in base units.
 *
 * `amount` rather than `uiAmount`: it is the integer string, so the sum stays a
 * `bigint` like the Base one, and the float `uiAmount` never enters. A wallet
 * with no USDC account yet has no entries, which sums to zero — a read that
 * succeeded, not a failure.
 */
async function readSolanaUsdc(owner: string, cancelled: AbortSignal): Promise<bigint> {
  // A deadline, like every request in `api/client.ts`, so a stalled RPC ends as
  // "Balance unavailable" instead of a pull that never stops spinning. Joined
  // to the query's own signal by hand: React Native's AbortSignal has no `any`.
  const controller = new AbortController();
  const abort = () => controller.abort();
  const deadline = setTimeout(abort, SOLANA_RPC_TIMEOUT_MS);
  cancelled.addEventListener('abort', abort);

  let response: Response;
  try {
    response = await fetch(env.solanaRpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getTokenAccountsByOwner',
        params: [owner, { mint: SOLANA_USDC }, { encoding: 'jsonParsed' }],
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(deadline);
    cancelled.removeEventListener('abort', abort);
  }
  if (!response.ok) throw new Error(`Solana RPC answered ${response.status}`);

  const body = (await response.json()) as {
    result?: {
      value: { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[];
    };
    error?: { message: string };
  };
  if (!body.result) throw new Error(body.error?.message ?? 'Solana RPC returned no result');

  return body.result.value.reduce(
    (sum, { account }) => sum + BigInt(account.data.parsed.info.tokenAmount.amount),
    0n,
  );
}
