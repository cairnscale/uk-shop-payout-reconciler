import test from 'node:test';
import './edge-cases.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { reconcileShopPayouts } from './index.mjs';

test('isolates unsplit gateway fees and missing orders in BigInt pence', () => {
  const shop = [
    { order_ref: '#CS-101', gross_gbp: '100.00', fee_gbp: '2.90', refund_gbp: '0.00' },
    { order_ref: '#CS-102', gross_gbp: '200.00', fee_gbp: '4.10', refund_gbp: '0.00' },
    { order_ref: '#CS-103', gross_gbp: '50.00', fee_gbp: '1.50', refund_gbp: '0.00' },
  ];
  const xero = [
    { reference: 'CS-101', posted_gbp: '100.00' },
    { reference: 'CS-102', posted_gbp: '195.90' },
  ];
  const rep = reconcileShopPayouts(shop, xero);
  assert.equal(rep.bridge.expectedNetDeposit, '£341.50');
  assert.equal(rep.bridge.unsplitGatewayFees, '£2.90');
  assert.equal(rep.bridge.missingInAccounts, '£48.50');
  assert.equal(rep.discrepancies.length, 2);
});

test('an order sold and refunded in full has nothing to book', () => {
  const rep = reconcileShopPayouts([
    { order_ref: '#CS-201', gross_gbp: '45.00', fee_gbp: '0.00', refund_gbp: '45.00' },
    { order_ref: '#CS-202', gross_gbp: '30.00', fee_gbp: '0.95', refund_gbp: '0.00' },
  ], [{ reference: 'CS-202', posted_gbp: '29.05' }]);
  assert.equal(rep.bridge.missingInAccounts, '£0.00');
  assert.equal(rep.discrepancies.length, 0);
});

test('the payout command reconciles two CSV files using exact pence', (t) => {
  const dir = mkdtempSync(fileURLToPath(new URL('./payout-test-', import.meta.url)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shop = join(dir, 'shop.csv');
  const ledger = join(dir, 'ledger.csv');
  writeFileSync(shop, 'order_ref,gross_gbp,fee_gbp\n#A,"1,000.50",0.30\n');
  writeFileSync(ledger, 'reference,posted_gbp\nA,1000.20\n');
  const result = spawnSync(process.execPath, ['cli.mjs', shop, ledger], {
    cwd: new URL('.', import.meta.url),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ordersChecked, 1);
  assert.equal(report.bridge.expectedNetDeposit, '£1000.20');
  assert.equal(report.bridge.unexplainedVariance, '£0.00');
  assert.deepEqual(report.discrepancies, []);
});
