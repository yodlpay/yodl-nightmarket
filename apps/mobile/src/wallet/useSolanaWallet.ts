/**
 * Privy's embedded Solana wallet, in the shape `<YodlProvider solana>` wants.
 *
 * Yodl asks a Solana wallet for its base58 address, verbatim, and a signer that
 * works on bytes:
 *
 *   signTransaction(serialized transaction) → the same bytes, our signature added
 *   signMessage(message)                    → the raw 64-byte signature
 *
 * The hosted page builds every transaction, has the wallet sign it and sends it
 * itself, so the app needs no Solana RPC and no transaction code of its own.
 *
 * Privy's provider speaks base64 strings rather than bytes, and its own
 * `signTransaction` wants a `@solana/web3.js` object. This adapter doesn't use
 * that one. Privy implements it as a `signMessage` over the transaction's message
 * bytes, followed by writing the signature into the transaction, and so does
 * `signInPlace`. Its docs show the same pattern for a transaction someone else
 * pays the fee for, which is what a Yodl deposit is. Doing it here costs a
 * dozen lines of byte offsets, where using Privy's version would cost a
 * dependency the app has no other use for. The base64 and base58 come from
 * `@scure/base`, which Privy already depends on.
 *
 * ── Provisioning ──────────────────────────────────────────────────────────────
 *
 * The same as the EVM wallet in `useWallet`. Privy creates this one at login
 * (`config.embedded.solana.createOnLogin` in `app/_layout.tsx`), and the effect
 * below is the backstop for a session signed in before that setting existed. It
 * waits for the EVM wallet, because Privy creates the Solana wallet against it
 * and fails while that one is still being made.
 */

import {
  getUserEmbeddedEthereumWallet,
  getUserEmbeddedSolanaWallet,
  useEmbeddedSolanaWallet,
  usePrivy,
} from '@privy-io/expo';
import { base58, base64 } from '@scure/base';
import type { SolanaSigner, SolanaWallet } from '@yodlpay/react-native';
import { useEffect, useMemo, useRef } from 'react';
import { warn } from '~/lib/log';
import { signInPlace } from './signInPlace';

type PrivySolanaWallet = NonNullable<ReturnType<typeof useEmbeddedSolanaWallet>['wallets']>[number];

/** `null` until Privy has a Solana wallet for this user. */
export function useSolanaWallet(): SolanaWallet | null {
  const { user } = usePrivy();
  const { wallets, create } = useEmbeddedSolanaWallet();
  const wallet = wallets?.[0];

  // Memoised per wallet because `<YodlProvider>` compares the signer by identity:
  // a new object on every render would read as a different wallet each time.
  const solana = useMemo(
    () => (wallet ? { address: wallet.address, signer: privySigner(wallet) } : null),
    [wallet],
  );

  // Keyed on the user id for the reason the EVM backstop is: a second account
  // signed in on the same device is a new question.
  const asked = useRef<string | null>(null);

  useEffect(() => {
    if (!user || !create || asked.current === user.id) return;
    if (!getUserEmbeddedEthereumWallet(user) || getUserEmbeddedSolanaWallet(user)) return;
    asked.current = user.id;
    // Logged rather than surfaced: without a Solana wallet the payer still pays
    // from the EVM one, so this is not worth a screen.
    create().catch((cause) => warn('wallet', 'Solana wallet not provisioned', cause));
  }, [user, create]);

  return solana;
}

function privySigner(wallet: PrivySolanaWallet): SolanaSigner {
  const address = base58.decode(wallet.address);

  /** Privy's `signMessage` takes bytes as base64 and answers the signature the same way. */
  const sign = async (bytes: Uint8Array) => {
    const provider = await wallet.getProvider();
    const { signature } = await provider.request({
      method: 'signMessage',
      params: { message: base64.encode(bytes) },
    });
    return base64.decode(signature);
  };

  return {
    signMessage: sign,
    signTransaction: (transaction) => signInPlace(transaction, address, sign),
  };
}
