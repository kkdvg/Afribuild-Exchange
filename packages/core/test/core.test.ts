import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSETS,
  canTransitionOrder,
  createQuote,
  createSellQuote,
  formatUnits,
  parseUnits,
  validateCryptoAddress,
  validateOrder,
} from '../src/index';

test('parseUnits and formatUnits handle exact bigint precision', () => {
  assert.equal(parseUnits('12.345678', 6), 12345678n);
  assert.equal(parseUnits('12.3456789', 6), null);
  assert.equal(parseUnits('-5', 6), null);
  assert.equal(formatUnits(12345678n, 6, 4), '12.3456');
  assert.equal(formatUnits(12000000n, 6, 4), '12');
});

test('createQuote respects payment method feePercent and livePriceXof override', () => {
  const usdt = ASSETS.find(a => a.symbol === 'USDT')!;
  const qWave = createQuote('buy', 100_000, usdt, 1.0, 'demo', 610);
  const qCard = createQuote('buy', 100_000, usdt, 2.5, 'demo', 610);
  assert.equal(qWave.feeFiat, 1000);
  assert.equal(qCard.feeFiat, 2500);
  assert.equal(qWave.indicativeRate, 610 * 1.015);
  assert.ok(BigInt(qWave.estimatedAssetUnits) > BigInt(qCard.estimatedAssetUnits));
});

test('createSellQuote computes net XOF accurately', () => {
  const usdt = ASSETS.find(a => a.symbol === 'USDT')!;
  const sell = createSellQuote('100', usdt, 1.5, 'demo', 620);
  assert.ok(sell);
  assert.ok(sell.estimatedFiat! > 0 && sell.estimatedFiat! < 100 * 620);
});

test('validateCryptoAddress verifies checksums and rejects malformed addresses', () => {
  assert.equal(validateCryptoAddress('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', 'TRON').valid, true);
  assert.equal(validateCryptoAddress('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwc', 'TRON').valid, false);

  assert.equal(validateCryptoAddress('0x71C7656EC7ab88b098defB751B7401B5f6d8976F', 'BSC').valid, true);
  assert.equal(validateCryptoAddress('0x71C7656EC7ab88b098defB751B7401B5f6d8976', 'BSC').valid, false);

  assert.equal(validateCryptoAddress('11111111111111111111111111111111', 'Solana').valid, true);
  assert.equal(validateCryptoAddress('not-a-solana-address', 'Solana').valid, false);

  assert.equal(
    validateCryptoAddress('0:0000000000000000000000000000000000000000000000000000000000000000', 'TON').valid,
    true
  );
  assert.equal(validateCryptoAddress('EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c', 'TON').valid, true);
  assert.equal(validateCryptoAddress('EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9d', 'TON').valid, false);

  assert.equal(validateCryptoAddress('rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh', 'Ripple').valid, true);
  assert.equal(validateCryptoAddress('rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTi', 'Ripple').valid, false);

  assert.equal(validateCryptoAddress('DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L', 'Dogecoin').valid, true);
  assert.equal(validateCryptoAddress('DH5yaieqoZN36fDVciNyRueRGvGLR3mr7M', 'Dogecoin').valid, false);
});

test('validateOrder rejects swap and enforces buy/sell bounds', () => {
  assert.equal(validateOrder({ kind: 'buy', amount: 25_000, asset: 'USDT' }), true);
  assert.throws(() => validateOrder({ kind: 'swap', asset: 'USDT' }));
  assert.throws(() => validateOrder({ kind: 'buy', amount: 500, asset: 'USDT' }));
  assert.throws(() => validateOrder({ kind: 'buy', amount: 25_000, asset: 'BTC' }));

  assert.equal(canTransitionOrder('AWAITING_PAYMENT', 'PAYMENT_DETECTED'), true);
  assert.equal(canTransitionOrder('COMPLETED', 'FAILED'), false);
});
