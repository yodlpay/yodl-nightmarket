import { SOLANA_CHAIN_ID } from '@nightmarket/shared';
import type { YodlPaymentDetails, YodlPaymentProps } from '@yodlpay/react-native';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Pay from '../app/(market)/pay';

/**
 * When the pay screen leaves, and what it takes with it.
 *
 * The real screen is rendered, and everything around it is a stand-in.
 * `<YodlPayment>` is one that keeps its props, so a test can fire the SDK's
 * callbacks in the order a wallet would.
 */

const WALLET = '0x000000000000000000000000000000000000c0de';
const WALLET_CHAIN = 8453;
const APPROVAL = `0x${'aa'.repeat(32)}`;
const PAYMENT = `0x${'bb'.repeat(32)}`;
/** 64 bytes of 1 in base58, which is the shape of a Solana signature. */
const SOLANA_SIGNATURE =
  '2AXDGYSE4f2sz7tvMMzyHvUfcoJmxudvdhBcmiUSo6ijwfYmfZYsKRxboQMPh3R4kUhXRVdtSXFXMheka4Rc4P2';

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  recordIntent: vi.fn(async () => {}),
  seedPendingPayment: vi.fn(),
  invalidateWalletData: vi.fn(),
  sdk: { props: null as YodlPaymentProps | null },
}));

vi.mock('react-native', () => ({
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock('expo-router', () => ({
  router: { replace: mocks.replace },
  useLocalSearchParams: () => ({ qr: 'a-payment-code' }),
}));
vi.mock('@privy-io/expo', () => ({
  usePrivy: () => ({ getAccessToken: async () => 'access-token' }),
}));
vi.mock('@yodlpay/react-native', () => ({
  isPaymentQr: () => true,
  waitForPaymentQrSupport: async () => {},
  YodlPayment: (props: YodlPaymentProps) => {
    mocks.sdk.props = props;
    return null;
  },
}));
vi.mock('~/api/client', () => ({ api: { recordIntent: mocks.recordIntent } }));
vi.mock('~/api/hooks', () => ({
  invalidateWalletData: mocks.invalidateWalletData,
  seedPendingPayment: mocks.seedPendingPayment,
}));
vi.mock('~/lib/log', () => ({ debug: () => {}, warn: () => {} }));
vi.mock('~/ui/Button', () => ({ Button: () => null }));
vi.mock('~/ui/Gate', () => ({ Gate: () => null }));
vi.mock('~/ui/Icon', () => ({ IconFinder: () => null }));
vi.mock('~/ui/Txt', () => ({ Txt: () => null }));
vi.mock('~/ui/theme', () => ({ useColors: () => ({}) }));
vi.mock('~/wallet/usePayFrom', () => ({ usePayFrom: () => ({ payFrom: 'evm' }) }));
vi.mock('~/yodl/HostedLoading', () => ({ HostedLoading: () => null }));
vi.mock('~/yodl/useEmailAttestation', () => ({ useEmailAttestation: () => async () => null }));
vi.mock('~/yodl/YodlHost', () => ({
  YodlHost: ({ children }: { children: (wallet: object) => ReactNode }) =>
    children({ address: WALLET, chainId: WALLET_CHAIN }),
}));
vi.mock('../app/(market)/_layout', () => ({ FROM_PAY: 'pay' }));

let root: Root;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  mocks.sdk.props = null;
  root = createRoot();
  await act(async () => root.render(<Pay />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

function sdk(): YodlPaymentProps {
  if (!mocks.sdk.props) throw new Error('<YodlPayment> is not on screen');
  return mocks.sdk.props;
}

const walletSends = (hash: string) =>
  act(async () => sdk().onTransactionSent?.(hash as `0x${string}`));

const yodlReports = (
  status: YodlPaymentDetails['status'],
  transaction: { hash: string; chainId?: number },
) => act(async () => sdk().onPaymentDetails?.({ status, transaction } as YodlPaymentDetails));

function expectLeftOnceWith(chainId: string, txHash: string) {
  expect(mocks.replace.mock.calls).toEqual([
    [
      {
        pathname: '/(market)/payment/[chainId]/[txHash]',
        params: { chainId, txHash, from: 'pay' },
      },
    ],
  ]);
  expect(mocks.seedPendingPayment.mock.calls).toEqual([[{ chainId, txHash, wallet: WALLET }]]);
  expect(mocks.recordIntent.mock.calls).toEqual([
    [{ chainId, txHash, wallet: WALLET }, 'access-token'],
  ]);
}

it('stays when the wallet sends a token approval', async () => {
  await walletSends(APPROVAL);

  expect(mocks.replace).not.toHaveBeenCalled();
  expect(mocks.seedPendingPayment).not.toHaveBeenCalled();
  expect(mocks.recordIntent).not.toHaveBeenCalled();
});

it("leaves on `submitted`, with the payment's own hash and the chain it was sent on", async () => {
  await walletSends(APPROVAL);
  await walletSends(PAYMENT);
  await yodlReports('submitted', { hash: PAYMENT, chainId: 42161 });

  expectLeftOnceWith('42161', PAYMENT);
  expect(mocks.invalidateWalletData).toHaveBeenCalledOnce();
});

it('leaves once, whatever arrives afterwards', async () => {
  await yodlReports('submitted', { hash: PAYMENT, chainId: WALLET_CHAIN });
  await yodlReports('submitted', { hash: PAYMENT, chainId: WALLET_CHAIN });
  await yodlReports('success', { hash: PAYMENT, chainId: WALLET_CHAIN });

  expectLeftOnceWith(String(WALLET_CHAIN), PAYMENT);
});

it.each(['processing', 'success', 'failure'] as const)('stays on `%s`', async (status) => {
  await yodlReports(status, { hash: PAYMENT, chainId: WALLET_CHAIN });

  expect(mocks.replace).not.toHaveBeenCalled();
  expect(mocks.recordIntent).not.toHaveBeenCalled();
});

it("falls back to the wallet's chain when the SDK names none", async () => {
  await yodlReports('submitted', { hash: PAYMENT });

  expectLeftOnceWith(String(WALLET_CHAIN), PAYMENT);
});

it('files a Solana signature under Solana', async () => {
  await yodlReports('submitted', { hash: SOLANA_SIGNATURE });

  expectLeftOnceWith(SOLANA_CHAIN_ID, SOLANA_SIGNATURE);
});

it('tells the hosted UI not to move on by itself, since this screen does', () => {
  expect(sdk().navigateOnSubmit).toBe('never');
});
