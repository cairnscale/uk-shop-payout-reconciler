import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, parseGbpPence } from './index.mjs';

// The v3.0.0 VAT year-to-month-end ordinary supply cases provide these gross
// values. The reconciler tracks the fee separately and makes no tax decision.
const settlements = [
  [2026, '£89,999.99', '£89,999.98', 8_999_999n],
  [2027, '£90,000.00', '£89,999.99', 9_000_000n],
  [2028, '£90,000.01', '£90,000.00', 9_000_001n],
];

for (const [year, gross, net, pence] of settlements) {
  test(year + ' tax year change keeps gross sales and penny fees separate across exports', () => {
    // The dates identify two batches. Only the matching order reference joins a payment.
    const oldRef = year + '-04-05-A';
    const newRef = year + '-04-06-A';
    const shopRows = [
      { order_ref: '#' + oldRef, gross_gbp: gross, fee_gbp: 0.01 },
      { order_ref: '#' + newRef, gross_gbp: gross, fee_gbp: 0.01 },
    ];
    const first = run({ shopRows: shopRows.slice(0, 1), ledgerRows: [] });
    assert.equal(parseGbpPence(first.bridge.missingInAccounts), pence - 1n);
    const settled = run({ shopRows, ledgerRows: [
      { order_ref: newRef, posted_gbp: gross },
      { order_ref: oldRef, posted_gbp: net },
    ] });
    assert.equal(parseGbpPence(settled.bridge.shopGross), 2n * pence);
    assert.equal(parseGbpPence(settled.bridge.accountsPosted), 2n * pence - 1n);
    assert.equal(settled.bridge.unsplitGatewayFees, '£0.01');
    assert.equal(settled.bridge.unexplainedVariance, '£0.01');
    assert.deepEqual(settled.discrepancies, [
      { order_ref: newRef, type: 'gross_posted_without_fee_split', delta: '£0.01' },
    ]);
  });
}

test('the extra day in February 2028 adds one retained fee to the monthly ledger', () => {
  for (const [year, feeTotal] of [[2026, '-£0.28'], [2027, '-£0.28'], [2028, '-£0.29']]) {
    const shopRows = [];
    const ledgerRows = [];
    for (let day = 1; Date.UTC(year, 1, day) < Date.UTC(year, 2, 1); day += 1) {
      const order_ref = new Date(Date.UTC(year, 1, day)).toISOString().slice(0, 10);
      shopRows.push({ order_ref, gross_gbp: 10, refund_gbp: 10, fee_gbp: 0.01 });
      ledgerRows.push({ order_ref, posted_gbp: 9.99 }, { order_ref, posted_gbp: -10 });
    }
    const result = run({ shopRows, ledgerRows });
    assert.equal(result.bridge.expectedNetDeposit, feeTotal);
    assert.equal(result.bridge.accountsPosted, feeTotal);
    assert.deepEqual(result.duplicateLedgerRefs, shopRows.map(row => row.order_ref));
    assert.deepEqual(result.discrepancies, []);
  }
});

test('large decimal strings retain a single penny across a refund and settlement', () => {
  const order_ref = '2028-Q4';
  const result = run({
    shopRows: [{ order_ref, gross_gbp: '90071992547410.01', refund_gbp: '90071992547410.00' }],
    ledgerRows: [{ order_ref, posted_gbp: 0.01 }],
  });
  assert.equal(result.bridge.expectedNetDeposit, '£0.01');
  assert.equal(result.bridge.unexplainedVariance, '£0.00');
});
