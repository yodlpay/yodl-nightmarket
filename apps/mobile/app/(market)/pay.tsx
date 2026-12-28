/**
 * The payment screen. Yodl owns it up to the point a transaction exists.
 *
 * `onPaymentDetails` reporting `submitted` is the handover: we seed the record,
 * leave for our own status screen, and post the intent behind us. That screen polls
 * the backend record until the payment settles. So the hosted UI covers choosing and
 * signing, and everything after it — waiting, settling, the receipt — is ours.
 *
 * `onTransactionSent` looks like the same moment and isn't. It fires for every
 * transaction the EVM wallet sends, so with a wallet that sends the token approval
 * and the payment separately, the first hash is the approval. Leaving then closes the
 * hosted UI before it has asked for the payment. It also never fires for a Solana
 * payment, which the hosted page sends itself. `submitted` covers every wallet.
 *
 * The record is what we render, not the SDK's bridged status. It is the same data
 * either way, but the backend's copy came in a signed notification, it survives the
 * app being backgrounded mid-payment, and it is still there when the user opens the
 * payment again a day later.
 *
 * The three props that shape the hosted surface — the submit policy, the ground
 * colour and the loader — are one decision: this screen owns both of the
 * transitions the user sees. Yodl does not move itself when a transaction lands,
 * and it does not draw the first thing on screen.
 *
 * The `qrData` guard stays load-bearing: `<YodlPayment>` renders *nothing* for a QR
 * it doesn't recognise, so an unguarded render is a blank screen, not an error.
 * It waits for `waitForPaymentQrSupport`, behind the same loader the hosted page
 * uses, because until the SDK has read Yodl's catalogue of payment codes
 * `isPaymentQr` says no to every code and `<YodlPayment>` renders nothing — and
 * a deep link that cold-starts the app can get here first.
 */

import { isSolanaSignature, SOLANA_CHAIN_ID } from '@nightmarket/shared';
import { brand } from '@nightmarket/theme';
import { usePrivy } from '@privy-io/expo';
import {
  isPaymentQr,
  waitForPaymentQrSupport,
  YodlPayment,
  type YodlPaymentDetails,
} from '@yodlpay/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { api } from '~/api/client';
import { invalidateWalletData, seedPendingPayment } from '~/api/hooks';
import { debug, warn } from '~/lib/log';
import { Button } from '~/ui/Button';
import { Gate } from '~/ui/Gate';
import { IconFinder } from '~/ui/Icon';
import { Txt } from '~/ui/Txt';
import { useColors } from '~/ui/theme';
import { usePayFrom } from '~/wallet/usePayFrom';
import { HostedLoading } from '~/yodl/HostedLoading';
import { useEmailAttestation } from '~/yodl/useEmailAttestation';
import { YodlHost } from '~/yodl/YodlHost';
import { FROM_PAY } from './_layout';

export default function Pay() {
  const { qr } = useLocalSearchParams<{ qr?: string }>();
  const [error, setError] = useState<Error | null>(null);
  const [qrSupport, setQrSupport] = useState(false);
  const { payFrom } = usePayFrom();

  useEffect(() => {
    void waitForPaymentQrSupport().then(() => setQrSupport(true));
  }, []);

  // The scanner already checked this. Checking again is not redundant: this
  // route is reachable by deep link, and a bad `qr` param would otherwise render
  // an empty black screen with no explanation. Only once the catalogue is in:
  // before that every code fails.
  if (!qr) return <NotAPaymentCode />;
  // The wallet choice is read from storage, and mounting before it lands would
  // sign the payer in with a wallet they didn't pick.
  if (!qrSupport || payFrom === null) {
    return (
      <View style={styles.wait}>
        <HostedLoading />
      </View>
    );
  }
  if (!isPaymentQr(qr)) return <NotAPaymentCode />;
  if (error) return <PaymentError error={error} />;

  return (
    <YodlHost payFrom={payFrom}>
      {({ address, chainId }) => (
        <PaymentSurface
          qr={qr}
          address={address}
          chainId={chainId}
          onFatal={(cause) => {
            // Logged as well as rendered, and kept in release builds. An SDK
            // error here can be kilobytes of ABI-encoded calldata with the part
            // that names the cause at the very end, which is readable in
            // `adb logcat | grep 'nm:'` and not on a phone screen.
            warn('pay', 'payment stopped', cause);
            setError(cause);
          }}
        />
      )}
    </YodlHost>
  );
}

function PaymentSurface({
  qr,
  address,
  chainId,
  onFatal,
}: {
  qr: string;
  address: string;
  chainId: number;
  onFatal: (error: Error) => void;
}) {
  const fetchEmailAttestation = useEmailAttestation('pay');
  const { getAccessToken } = usePrivy();
  const handedOver = useRef(false);

  /**
   * `wallet` is the EVM address for a Solana payment too. It is what the feed is
   * read by, and with both wallets it is the account Yodl signs in. A host with
   * only a Solana wallet passes its base58 address; the API takes either.
   */
  const handOver = useCallback(
    (chainId: string, txHash: string) => {
      seedPendingPayment({ chainId, txHash, wallet: address });

      router.replace({
        pathname: '/(market)/payment/[chainId]/[txHash]',
        // Not read by the screen — the layout reads it to pick the presentation.
        params: { chainId, txHash, from: FROM_PAY },
      });

      // Fire and forget: neither the promise nor the query client belongs to this
      // screen, so both outlive the navigation above. `api.recordIntent`
      // documents what a lost intent costs.
      void getAccessToken()
        .then((token) => api.recordIntent({ chainId, txHash, wallet: address }, token))
        // A payment now exists that the feed has never heard of. This is one of
        // the two moments the app knows the server changed, and saying so here is
        // what replaced refetching every screen whenever it came back into view.
        .then(invalidateWalletData)
        .catch((cause) => warn('pay', 'intent not recorded', cause));
    },
    [address, getAccessToken],
  );

  const handlePaymentDetails = useCallback(
    (details: YodlPaymentDetails) => {
      debug('pay', `payment status → ${details.status}`);
      // A status can arrive more than once, and leaving can't.
      if (details.status !== 'submitted' || handedOver.current) return;
      handedOver.current = true;

      // The chain the hash was sent on comes with it. The wallet may have switched
      // chains for this payment, so the one it is on now is only the fallback, for a
      // field the SDK's types leave optional. A base58 hash is always Solana.
      const { hash, chainId: sentOn = chainId } = details.transaction;
      handOver(isSolanaSignature(hash) ? SOLANA_CHAIN_ID : String(sentOn), hash);
    },
    [chainId, handOver],
  );

  return (
    <View style={styles.fill}>
      <YodlPayment
        qrData={qr}
        // What makes the hosted UI report `submitted` instead of moving to its own
        // status screen. The two go together: without the handover below, the user is
        // left on a busy payment screen with no way forward.
        navigateOnSubmit="never"
        style={styles.fill}
        // Ink in both schemes, matching the shell the hosted surface paints.
        backgroundColor={brand.surface}
        renderLoading={() => <HostedLoading />}
        // When this lands is the only view we have of real-network boot time.
        onReady={() => debug('pay', 'hosted UI ready')}
        // A wallet with no Yodl account gets asked to register right here, in the
        // middle of paying — which is the moment an OTP hurts most, since there
        // is a merchant waiting. Supplying the fetcher on this surface is what
        // makes that registration able to take the fast path at all.
        fetchEmailAttestation={fetchEmailAttestation}
        // A log line and nothing else — see the header.
        onTransactionSent={(txHash) => debug('pay', `wallet sent ${txHash}`)}
        // Past the handover, log only: anything after `submitted` arrives on a
        // surface the user has left, and the record, not a bridged status
        // string, is what we render.
        onPaymentDetails={handlePaymentDetails}
        onError={(cause) => onFatal(cause)}
      />
    </View>
  );
}

/**
 * Both fallbacks are `<Gate>`s, which is the same shape the camera and wallet
 * gates use: copy pushed to the top of the fold, the way out in the thumb arc.
 * A hosted surface that failed is a dead end like any other, and it would be odd
 * for the app to have a second error layout just because the thing that stopped
 * was a WebView.
 */
function NotAPaymentCode() {
  const colors = useColors();

  return (
    <Gate
      icon={<IconFinder size={26} color={colors.textSecondary} />}
      eyebrow="Nothing to pay"
      title="That isn't a Yodl code"
      body="Yodl reads the QR standards merchants already print in Brazil, Argentina, Vietnam and the Philippines. This one isn't among them."
      action={<Button label="Back to the scanner" onPress={() => router.replace('/(market)')} />}
    />
  );
}

function PaymentError({ error }: { error: Error }) {
  const colors = useColors();

  return (
    <Gate
      icon={<IconFinder size={26} color={colors.textSecondary} />}
      eyebrow="Payment"
      title="The payment stopped"
      body="Nothing was charged unless you saw a confirmation. If a transaction was sent, it will appear in your activity once Yodl indexes it."
      action={
        <>
          <Button label="Back to the scanner" onPress={() => router.replace('/(market)')} />
          <Button
            label="See my activity"
            variant="quiet"
            onPress={() => router.replace('/(market)/activity')}
          />
        </>
      }
      // Mono, because this string is machine output and not a sentence we wrote.
      // Under the actions rather than in the body: the user's way out should not
      // have to be read past an SDK error to be found.
      note={
        <Txt variant="mono" tone="error">
          {error.message}
        </Txt>
      }
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  /** `YodlHost`'s wait frame: centred on the Ink the hosted surface will paint. */
  wait: { flex: 1, backgroundColor: brand.surface, alignItems: 'center', justifyContent: 'center' },
});
