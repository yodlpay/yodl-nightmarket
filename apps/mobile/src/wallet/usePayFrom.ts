/**
 * Which wallet pays: the EVM one or the Solana one.
 *
 * Chosen on the scanner and remembered, like the card a payments app keeps on
 * file: the choice is made once and changed when the payer wants to, so a scan
 * at a stall never asks it again. Base is the answer until the payer picks.
 *
 * Only the chosen wallet is handed to `<YodlPayment>`, and Yodl signs the payer
 * in with the wallet it is given. So the two choices are two Yodl accounts: the
 * EVM wallet's, and the Solana wallet's, signed in with Sign In With Solana.
 *
 * The store is a query over SecureStore, the same shape `useYodlAccount` uses:
 * device storage only this hook writes, read once per session.
 */

import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import { useCallback } from 'react';

export type PayFrom = 'evm' | 'solana';

const KEY = 'nightmarket-pay-from';

const payFromQuery = queryOptions({
  queryKey: ['pay-from'] as const,
  // A failed read is "not chosen yet", which is Base.
  queryFn: async (): Promise<PayFrom> =>
    (await SecureStore.getItemAsync(KEY).catch(() => null)) === 'solana' ? 'solana' : 'evm',
  staleTime: Number.POSITIVE_INFINITY,
  gcTime: Number.POSITIVE_INFINITY,
});

/** `payFrom` is `null` while storage is read, so nothing mounts against a guess. */
export function usePayFrom() {
  const queryClient = useQueryClient();
  const { data } = useQuery(payFromQuery);

  const setPayFrom = useCallback(
    (next: PayFrom) => {
      queryClient.setQueryData(payFromQuery.queryKey, next);
      void SecureStore.setItemAsync(KEY, next).catch(() => {});
    },
    [queryClient],
  );

  return { payFrom: data ?? null, setPayFrom };
}
