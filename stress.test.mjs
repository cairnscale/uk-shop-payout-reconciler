import assert from 'node:assert/strict';
import { formatPenceGbp, parseGbpPence, run } from './index.mjs';
import { stress } from './seeded-cases.mjs';

// Insert the decimal point in the digits directly, including beyond safe Number precision.
function pounds(pence) {
  const digits = String(pence < 0n ? -pence : pence).padStart(3, '0');
  return (pence < 0n ? '-£' : '£') + digits.slice(0, -2) + '.' + digits.slice(-2);
}

stress('split postings conserve pence and reject malformed sales', 0x5a1e2026, (rng, i) => {
  const boundary = rng.pick([0n, 9_000_000n, 2n ** 53n, 10n ** 27n]);
  const gross = i % 2 ? BigInt(rng.int(-99_999_999, 99_999_999)) : boundary + BigInt(rng.int(-1, 1));
  const fee = BigInt(rng.int(1, 9999));
  const refund = rng.pick([0n, gross, BigInt(rng.int(0, 99_999))]);
  const drift = rng.pick([0n, fee, 1n, -1n, BigInt(rng.int(-999, 999))]);
  const net = gross - refund - fee;
  assert.equal(formatPenceGbp(net), pounds(net));
  assert.equal(parseGbpPence(pounds(net)), net);

  const ref = rng.pick(['__proto__', 'constructor', 'prototype', 'straße', '東京', '🛒', 'e\u0301']);
  const sale = { order_ref: '#' + ref, gross_gbp: pounds(gross), fee_gbp: pounds(fee), refund_gbp: pounds(refund) };
  const ledgerRows = [
    { order_ref: ref, posted_gbp: pounds(gross - fee) },
    { order_ref: ref, posted_gbp: pounds(drift - refund) },
  ];
  const result = run({ shopRows: [sale], ledgerRows });
  assert.deepEqual(result.duplicateLedgerRefs, [ref.toUpperCase()]);
  assert.equal(result.bridge.expectedNetDeposit, pounds(net));
  assert.equal(result.bridge.accountsPosted, pounds(net + drift));
  assert.equal(result.bridge.unexplainedVariance, pounds(drift));
  assert.equal(result.bridge.unsplitGatewayFees, pounds(drift === fee ? fee : 0n));
  assert.deepEqual(result.discrepancies, drift === 0n ? [] : [{
    order_ref: ref.toUpperCase(),
    type: drift === fee ? 'gross_posted_without_fee_split' : 'amount_mismatch',
    delta: pounds(drift),
  }]);

  const noise = rng.text(i);
  const [bad, error_code, suffix] = [
    [{ order_ref: '🛒'.repeat(129) + noise }, 'PAYLOAD_TOO_LARGE', '.order_ref'],
    [{ order_ref: ref + '\u0000' + noise.slice(0, 32) }, 'INVALID_FORMAT', '.order_ref'],
    [{ fee_gbp: pounds(fee) + rng.int(1, 9) }, 'INVALID_FORMAT', '.fee_gbp'],
    [{ sale_date: rng.int(2000, 2099) + '-02-30' }, 'UNKNOWN_PROPERTY', ''],
    [rng.record({}, i), 'UNKNOWN_PROPERTY', ''],
  ][i % 5];
  assert.deepEqual(run({ shopRows: [{ ...sale, ...bad }], ledgerRows }),
    { ok: false, error_code, path: '$.shopRows[0]' + suffix });
});
