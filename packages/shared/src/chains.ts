/**
 * Chains, from viem's registry rather than from a map written here.
 *
 * There used to be two hand-kept tables in this package — one of display names,
 * one of explorer hosts — and two more lists in the app: `SUPPORTED_CHAIN_IDS`
 * for the Yodl SDK and `SUPPORTED_CHAINS` for Privy, with a comment on each
 * begging the reader to keep them in sync. viem already ships all four facts per
 * chain (id, name, explorer, RPC), and the app already depends on viem for the
 * balance read, so the tables were a copy of a dependency we were shipping anyway.
 *
 * Everything is derived from `SUPPORTED_CHAINS` below. A chain added there is
 * added to Privy's allowlist, to the SDK's supported ids, to `chainName` and to
 * `explorerUrl` in one edit — which is the whole reason for this file.
 *
 * Solana is the one chain viem does not have. Its record comes from
 * `@yodlpay/tokenlists`, Yodl's own registry, which shapes it like viem's (a
 * `name` and a default block explorer) so the two lookups below read it the same
 * way.
 *
 * Imported from its `/chains` entry, here and everywhere else in this package.
 * The package root also loads Ajv and compiles a JSON schema at import time,
 * which would put a validator nothing here uses on the app's cold start.
 */

import { SOLANA_CHAIN } from '@yodlpay/tokenlists/chains';
import type { Chain } from 'viem/chains';
import { arbitrum, base, mainnet, optimism, polygon } from 'viem/chains';

/**
 * Chains the wallet is allowed to be on, and the single source both the Yodl SDK
 * and Privy read.
 *
 * Base and Arbitrum are where Yodl's supported corridors settle today; mainnet is
 * here so a wallet that starts on it has somewhere to switch *from* rather than
 * erroring. Privy refuses a `wallet_switchEthereumChain` outside this list and
 * Yodl's hosted UI asks for exactly the chains it was told about — a disagreement
 * between the two used to surface as a payment dying at the switch step with an
 * error the user could not act on. They cannot disagree now.
 */
export const SUPPORTED_CHAINS = [base, arbitrum, mainnet] as const;

export const SUPPORTED_CHAIN_IDS: readonly number[] = SUPPORTED_CHAINS.map((chain) => chain.id);

/**
 * Chains we can *name*, which is a longer list than the chains we can be on.
 *
 * A webhook is a claim from the internet: it carries whatever chain the payment
 * was actually made on, which need not be one the app can switch to. Naming
 * Polygon correctly on a row we cannot originate costs one import.
 */
const KNOWN_CHAINS: readonly Chain[] = [...SUPPORTED_CHAINS, optimism, polygon];

/**
 * Solana mainnet's id, `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`.
 *
 * A CAIP-2 string rather than a number, because Solana has no EIP-155 id. It is
 * what Yodl writes as a Solana payment's `chainId`, in the webhook and in the
 * Payments API, so it is also what this app stores and routes by.
 */
export const SOLANA_CHAIN_ID = SOLANA_CHAIN.id;

/** viem's chain record, or `undefined` for an id we don't carry. */
export function chainFor(chainId: string | number): Chain | undefined {
  const id = Number(chainId);
  return Number.isFinite(id) ? KNOWN_CHAINS.find((chain) => chain.id === id) : undefined;
}

/**
 * Human label for a chain id. Unknown chains show their number rather than
 * "Unknown" — a number is a fact the user can look up.
 *
 * The names are viem's, which are the chains' own: "Arbitrum One", not the
 * "Arbitrum" this used to say, and "OP Mainnet" rather than "Optimism".
 */
export function chainName(chainId: string | number): string {
  return namedChain(chainId)?.name ?? `Chain ${chainId}`;
}

/**
 * Where to read a transaction outside this app.
 *
 * Deliberately **not** defaulted the way `chainName` is: guessing a host produces
 * a link that 404s or — worse — resolves to a different chain's explorer and
 * shows nothing. `null` is the caller's cue to hide the control rather than offer
 * a dead one. viem carries the explorer per chain, so this is now the same lookup
 * as the name rather than a second table that could disagree with it.
 */
export function explorerUrl(chainId: string | number, txHash: string): string | null {
  const explorer = namedChain(chainId)?.blockExplorers?.default.url;
  return explorer ? `${explorer}/tx/${txHash}` : null;
}

/** The chains we can name and link: viem's, plus Solana. */
const namedChain = (chainId: string | number) =>
  chainId === SOLANA_CHAIN_ID ? SOLANA_CHAIN : chainFor(chainId);
