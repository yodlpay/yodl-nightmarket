import { describe, expect, it } from 'vitest';
import { signInPlace } from '../src/wallet/signInPlace';

/**
 * Transactions built byte by byte, so every offset `signInPlace` reads is one
 * this file wrote down. The signer is a fake that records what it was asked to
 * sign and answers a recognisable 64 bytes: what is under test is where those
 * bytes land and what is left alone, not ed25519.
 */

const key = (fill: number) => new Uint8Array(32).fill(fill);
const signature = (fill: number) => new Uint8Array(64).fill(fill);

const FEE_PAYER = key(0x11);
const WALLET = key(0x22);
const PROGRAM = key(0x33);
const BLOCKHASH = key(0xbb);
const SIGNED = signature(0x5e);

function transaction({
  versioned,
  signers,
  others = [PROGRAM],
  signatures = signers.map(() => signature(0)),
}: {
  versioned: boolean;
  signers: Uint8Array[];
  others?: Uint8Array[];
  signatures?: Uint8Array[];
}) {
  const accounts = [...signers, ...others];
  const message = Uint8Array.from([
    ...(versioned ? [0x80] : []),
    // Header: signers, read-only signers, read-only non-signers.
    signers.length,
    0,
    others.length,
    accounts.length,
    ...accounts.flatMap((account) => [...account]),
    ...BLOCKHASH,
    // No instructions, and for v0 no address table lookups.
    0,
    ...(versioned ? [0] : []),
  ]);
  const bytes = Uint8Array.from([
    signatures.length,
    ...signatures.flatMap((slot) => [...slot]),
    ...message,
  ]);
  return { bytes, message };
}

function fakeSigner() {
  const asked: Uint8Array[] = [];
  return {
    asked,
    sign: async (message: Uint8Array) => {
      asked.push(message.slice());
      return SIGNED;
    },
  };
}

const slot = (bytes: Uint8Array, index: number) =>
  bytes.slice(1 + index * 64, 1 + (index + 1) * 64);

describe('signInPlace', () => {
  it('signs a legacy transaction in slot 0 and leaves the message alone', async () => {
    const { bytes, message } = transaction({ versioned: false, signers: [WALLET] });
    const { asked, sign } = fakeSigner();

    const signed = await signInPlace(bytes, WALLET, sign);

    expect(asked).toEqual([message]);
    expect(slot(signed, 0)).toEqual(SIGNED);
    expect(signed.slice(65)).toEqual(message);
    expect(signed.length).toBe(bytes.length);
  });

  it('signs a v0 transaction in the slot after the fee payer, keeping its signature', async () => {
    const feePayerSignature = signature(0xaa);
    const { bytes, message } = transaction({
      versioned: true,
      signers: [FEE_PAYER, WALLET],
      signatures: [feePayerSignature, signature(0)],
    });
    const { asked, sign } = fakeSigner();

    const signed = await signInPlace(bytes, WALLET, sign);

    expect(asked).toEqual([message]);
    expect(slot(signed, 0)).toEqual(feePayerSignature);
    expect(slot(signed, 1)).toEqual(SIGNED);
    // Blockhash, fee payer and instructions are all in the message.
    expect(signed.slice(1 + 2 * 64)).toEqual(message);
  });

  it('does not change the transaction it was given', async () => {
    const { bytes } = transaction({ versioned: true, signers: [FEE_PAYER, WALLET] });
    const before = bytes.slice();

    await signInPlace(bytes, WALLET, fakeSigner().sign);

    expect(bytes).toEqual(before);
  });

  it('refuses a transaction that does not name the wallet', async () => {
    const { bytes } = transaction({ versioned: true, signers: [FEE_PAYER] });
    const { asked, sign } = fakeSigner();

    await expect(signInPlace(bytes, WALLET, sign)).rejects.toThrow(
      'This transaction does not ask the wallet to sign it',
    );
    expect(asked).toEqual([]);
  });

  it('refuses a transaction that names the wallet only as a non-signer', async () => {
    const { bytes } = transaction({
      versioned: false,
      signers: [FEE_PAYER],
      others: [WALLET, PROGRAM],
    });
    const { asked, sign } = fakeSigner();

    await expect(signInPlace(bytes, WALLET, sign)).rejects.toThrow();
    expect(asked).toEqual([]);
  });
});
