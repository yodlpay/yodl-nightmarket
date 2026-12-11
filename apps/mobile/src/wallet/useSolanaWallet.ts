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
 * `signInPlace` below. Its docs show the same pattern for a transaction someone
 * else pays the fee for, which is what a Yodl deposit is. Doing it here costs a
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

/**
 * Sign a serialized transaction and return it with the signature written in.
 *
 * The wire format is a signature count, that many 64-byte signature slots, then
 * the message. A versioned message opens with a byte that has its top bit set;
 * then a three-byte header whose first byte is the number of signers, the
 * account count, and the 32-byte accounts, signers first. Our slot is our
 * address's position among those signers: Yodl's fee payer signs first, so it is
 * not slot 0. Both counts are compact-u16, which is a single byte below 128,
 * more than a 1232-byte transaction can hold.
 *
 * Nothing else is touched, so the blockhash, the fee payer and the instructions
 * come back as they went in.
 */
async function signInPlace(
  transaction: Uint8Array,
  address: Uint8Array,
  sign: (message: Uint8Array) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const message = transaction.subarray(1 + (transaction[0] ?? 0) * 64);
  const header = (message[0] ?? 0) & 0x80 ? 1 : 0;
  const signers = message[header] ?? 0;
  const accounts = header + 4;

  for (let slot = 0; slot < signers; slot++) {
    const account = message.subarray(accounts + slot * 32, accounts + (slot + 1) * 32);
    if (account.every((byte, index) => byte === address[index])) {
      const signed = transaction.slice();
      signed.set(await sign(message), 1 + slot * 64);
      return signed;
    }
  }

  throw new Error('This transaction does not ask the wallet to sign it');
}
