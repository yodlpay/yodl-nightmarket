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
 *
 * A module of its own, with no imports, so `test/signInPlace.test.ts` can run it
 * under Node: `useSolanaWallet` imports Privy, which needs the app around it.
 */
export async function signInPlace(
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
