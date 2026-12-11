/**
 * "Pay from": the sheet the scanner's wallet strip opens.
 *
 * The shape is the one Family and Cash App use for the same question: a short
 * sheet, one row per wallet, each naming its network and showing its address so
 * the two can't be mistaken for each other. Each row carries its own balance,
 * because "which one can pay for this" is the reason to open it. A tap picks and
 * closes; there is no Continue, since nothing is spent here.
 *
 * Selection is a fill step, like the Top up toggle: the chosen row is raised to
 * `surface` and the other sits inset. Not the accent, which means settled money.
 *
 * The line under the rows is the one consequence a payer can't see coming:
 * Yodl signs in with the wallet that pays, so each wallet is its own Yodl
 * account, with its own history.
 */

import { chainName, SOLANA_CHAIN_ID, truncateAddress } from '@nightmarket/shared';
import { radius, space } from '@nightmarket/theme';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Txt } from '~/ui/Txt';
import { useColors } from '~/ui/theme';
import { BALANCE_CHAIN_ID, useBalance } from './useBalance';
import type { PayFrom } from './usePayFrom';
import type { useWallet } from './useWallet';

export function PayFromSheet({
  open,
  onClose,
  value,
  onChange,
  wallet,
  solanaAddress,
}: {
  open: boolean;
  onClose: () => void;
  value: PayFrom;
  onChange: (payFrom: PayFrom) => void;
  wallet: ReturnType<typeof useWallet>;
  solanaAddress: string;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const evm = useBalance(wallet, null);
  const solana = useBalance(null, solanaAddress);

  const rows = [
    { id: 'evm', network: chainName(BALANCE_CHAIN_ID), address: wallet.address, balance: evm },
    { id: 'solana', network: chainName(SOLANA_CHAIN_ID), address: solanaAddress, balance: solana },
  ] as const;

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" style={styles.scrim} onPress={onClose} />
      <View
        style={[
          styles.sheet,
          { backgroundColor: colors.bg, paddingBottom: insets.bottom + space.lg },
        ]}
      >
        <Txt variant="heading">Pay from</Txt>

        {rows.map(({ id, network, address, balance }) => {
          const selected = id === value;
          return (
            <Pressable
              key={id}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${network}, ${balance.data?.amount ?? 'balance not known'}`}
              onPress={() => {
                onChange(id);
                onClose();
              }}
              style={[
                styles.row,
                { backgroundColor: selected ? colors.surface : colors.surfaceSecondary },
              ]}
            >
              <View style={styles.identity}>
                <Txt variant="bodyStrong">{network}</Txt>
                <Txt variant="mono" tone="secondary" numberOfLines={1}>
                  {address ? truncateAddress(address) : 'Connecting…'}
                </Txt>
              </View>
              <Txt variant="amountRow" tone={balance.data ? 'primary' : 'muted'}>
                {balance.data?.amount ?? '—'}
              </Txt>
            </Pressable>
          );
        })}

        <Txt variant="small" tone="muted">
          Yodl signs you in with the wallet that pays, so each wallet has its own Yodl account and
          history.
        </Txt>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: {
    gap: space.md,
    paddingTop: space.xl,
    paddingHorizontal: space.lg,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    minHeight: 64,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.control,
  },
  identity: { gap: 2, flexShrink: 1 },
});
