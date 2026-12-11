/**
 * `<YodlProvider>`, wired to Privy, with the wait states handled once.
 *
 * All three hosted surfaces need the same four things — the SDK instance, a live
 * provider, a live address and a live chain id — and all three have the same
 * problem while Privy is still resolving them: the Yodl components can't be
 * mounted with `null`s, and mounting them with placeholder values would point the
 * hosted UI at the wrong chain.
 *
 * So this renders `HostedLoading` until the wallet is genuinely ready and only
 * then mounts the provider. Everything below it can assume a connected wallet.
 *
 * The Solana wallet rides along beside it as `solana`, and is not waited for.
 * With both wallets the EVM one signs the payer in to Yodl and either one can
 * pay; a Solana wallet that arrives a moment later is added to the live page by
 * the SDK, so holding the EVM payer back for it would only be a longer spinner.
 *
 * The payment surface is the exception: it passes `payFrom`, the wallet the
 * payer chose on the scanner, and only that one is handed to Yodl. Yodl signs
 * the payer in with the wallet it gets, so a Solana payment is made from the
 * Solana wallet's own Yodl account. That one *is* waited for — mounting without
 * it would sign the EVM account in instead. The EVM wallet is still waited for
 * either way, because the record of a payment is filed under its address.
 *
 * That is the same component `pay` hands the SDK as `renderLoading`: the wallet
 * wait and the hosted surface's own boot are one pause to the user.
 *
 * The theme is passed here rather than per component: `theme` and `themeMode` on
 * the provider are defaults for every hosted component beneath it, so payment,
 * signup and dashboard all inherit one palette and stay in step with the app
 * chrome for free.
 */

import { brand, nightmarketYodlTheme, space } from '@nightmarket/theme';
import { YodlProvider, type YodlTheme } from '@yodlpay/react-native';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import type { PayFrom } from '~/wallet/usePayFrom';
import { useSolanaWallet } from '~/wallet/useSolanaWallet';
import { useWallet } from '~/wallet/useWallet';
import { HostedLoading } from './HostedLoading';
import { sdk } from './sdk';
import { useYodl7702Provider } from './use7702Provider';

/**
 * The one place the shared palette meets the SDK's real type.
 *
 * `packages/theme` declares its own structural mirror of `YodlTheme` so it can
 * stay dependency-free; this annotation is what makes that safe. If the SDK's
 * token contract ever changes, the error lands here rather than at runtime as a
 * theme that silently falls back to stock Yodl.
 */
const theme: YodlTheme = nightmarketYodlTheme;

export function YodlHost({
  payFrom,
  children,
}: {
  /** Hand Yodl only this wallet. Left out, it gets both. */
  payFrom?: PayFrom;
  children: (wallet: { address: string; chainId: number }) => ReactNode;
}) {
  const { provider, address, chainId, isConnected, error } = useWallet();
  const solana = useSolanaWallet();

  // The wrapper goes on here rather than in `useWallet` because it is a Yodl
  // concern, not a Privy one: it exists solely so the hosted UI's EIP-5792 batch
  // can execute. The balance reads elsewhere in the app use the raw Privy
  // provider from `useWallet` and have no business behind a batching shim.
  const yodlProvider = useYodl7702Provider(provider);

  if (
    !isConnected ||
    !yodlProvider ||
    !address ||
    chainId === null ||
    (payFrom === 'solana' && !solana)
  ) {
    // The centring lives here rather than in `HostedLoading`: on the pay path
    // that component is drawn inside the SDK's overlay, which is already a
    // centred fill. This is also the only place a wallet that failed to
    // provision can be seen, now that no screen asks anyone to create one.
    return (
      <View style={styles.wait}>
        <HostedLoading error={error} />
      </View>
    );
  }

  const evm = { provider: yodlProvider, address, chainId };
  const wallets =
    payFrom === 'solana' && solana
      ? { solana }
      : payFrom === 'evm'
        ? evm
        : { ...evm, solana: solana ?? undefined };

  return (
    <YodlProvider
      sdk={sdk}
      {...wallets}
      theme={theme}
      // `system` rather than a pinned mode: the app follows the device, and a
      // hosted screen that stays dark inside a light app is the exact seam the
      // shared palette exists to remove.
      themeMode="system"
    >
      {children({ address, chainId })}
    </YodlProvider>
  );
}

const styles = StyleSheet.create({
  /**
   * The shell the hosted surface is about to paint, not dark mode's ground —
   * same hex, but this frame is Ink in a light-mode session too.
   */
  wait: {
    flex: 1,
    backgroundColor: brand.surface,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
  },
});
