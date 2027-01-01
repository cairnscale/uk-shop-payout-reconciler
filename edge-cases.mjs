import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseCsv, parseGbpPence, formatPenceGbp, reconcileShopPayouts } from './index.mjs';

// Each property has its own seed so running a single test replays the same cases.
function generator(seed) {
  return (limit) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 0x100000000 * limit);
  };
}

test('GBP parsing accepts grouped pounds, signed amounts and trailing fractional zeroes', () => {
  for (const [input, pence] of [
    ['  -£1,200.4500  ', -120045n], ['£-0.01', -1n], ['1\u00a0000.5', 100050n],
    ['- £1', -100n], ['£ -1', -100n], ['£ 12\u202f345.67', 1234567n], ['1 000', 100000n],
    ['000.00', 0n], [21n, 2100n], [0.01, 1n], [null, 0n], [undefined, 0n], [' ', 0n],
  ]) assert.equal(parseGbpPence(input), pence);
  assert.equal(formatPenceGbp(0n), '£0.00');
  assert.equal(formatPenceGbp(-1n), '-£0.01');
  assert.equal(formatPenceGbp(900719925474099312345n), '£9007199254740993123.45');
});

test('malformed amounts cannot be turned into a larger number by stripping punctuation', () => {
  for (const bad of ['£', ',', '1,2', ',123', '12,34,567', '1 2', '1£2', '££2', '1,000,', '1.0,0',
    '1.2.3', '0x10', '1e2', '12.0001', '-0.005', NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => parseGbpPence(bad), RangeError, String(bad));
  }
  for (const bad of [false, [], [1], {}, { toString: () => '123' }]) {
    assert.throws(() => parseGbpPence(bad), TypeError);
  }
});

test('seeded GBP round trips preserve arbitrary signed pence and reject sub-penny changes', () => {
  const next = generator(0x71af90e1);
  for (let i = 0; i < 300; i += 1) {
    const pence = (BigInt(next(0x100000000)) << 32n) + BigInt(next(0x100000000)) - (1n << 63n);
    const printed = formatPenceGbp(pence);
    assert.equal(parseGbpPence(printed), pence, printed);
    assert.throws(() => parseGbpPence(printed + (next(9) + 1)), /Sub-penny/, printed);
  }
});

test('CSV normalises headers, ignores blank lines and pads missing trailing cells', () => {
  assert.deepEqual(parseCsv(null), []);
  assert.deepEqual(parseCsv(Buffer.from('a\n1')), [{ a: '1' }]);
  assert.deepEqual(parseCsv('a,b\r\n  \r\n'), []);
  assert.deepEqual(parseCsv('\uFEFF\nOrder Ref, Gross-GBP ,Notes\r\nx,"1,000.50"\ry,0,'), [
    { order_ref: 'x', gross_gbp: '1,000.50', notes: '' },
    { order_ref: 'y', gross_gbp: '0', notes: '' },
  ]);
});

test('CSV handles empty quoted cells, escaped quotes and embedded newlines as one record', () => {
  assert.deepEqual(parseCsv('a,b,c\n"", "a""b", "x\r\ny"\r\n"""" ,"", z'), [
    { a: '', b: 'a"b', c: 'x\r\ny' }, { a: '"', b: '', c: 'z' },
  ]);
  assert.deepEqual(parseCsv('a\n""\n'), [{ a: '' }]);
});

test('CSV treats prototype names as ordinary own keys without replacing the object prototype', () => {
  const [row] = parseCsv('__proto__,constructor,prototype\nsample,a,b');
  assert.equal(Object.getPrototypeOf(row), Object.prototype);
  assert.equal(Object.hasOwn(row, '__proto__'), true);
  assert.equal(row.__proto__, 'sample');
  assert.equal(row.constructor, 'a');
  assert.equal(row.prototype, 'b');
});

test('CSV rejects unclosed or stray quotes, ambiguous headers and extra columns', () => {
  for (const text of ['a\n"x', 'a\na"b', 'a\n"x"b', 'a,b\nx,1,000', 'A B,a-b\n1,2']) {
    assert.throws(() => parseCsv(text), SyntaxError, text);
  }
  assert.throws(() => parseCsv({}), TypeError);
});

test('seeded CSV writer round trips punctuation, Unicode and multiple records', () => {
  const next = generator(0x428c0ffe);
  const alphabet = ['a', ',', '"', '£', '9', '\n', '\r', ' ', '\t', 'β'];
  const cell = () => Array.from({ length: next(16) }, () => alphabet[next(alphabet.length)]).join('');
  const records = Array.from({ length: 120 }, () => [cell(), cell(), cell()]);
  const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
  const data = records.map((row) => row.map(quote).join(',')).join('\r\n');
  assert.deepEqual(parseCsv('a,b,c\r\n' + data), records.map(([a, b, c]) => ({
    a: a.trim(), b: b.trim(), c: c.trim(),
  })));
});

test('empty exports have no discrepancies and return zero for every bridge amount', () => {
  const report = reconcileShopPayouts([], []);
  assert.equal(report.ordersChecked, 0);
  assert.equal(report.ledgerEntriesChecked, 0);
  assert.deepEqual(report.duplicateLedgerRefs, []);
  assert.deepEqual(report.discrepancies, []);
  assert.deepEqual(Object.values(report.bridge), Array(9).fill('£0.00'));
});

test('references accept aliases and numeric zero, but blank references are ignored', () => {
  const report = reconcileShopPayouts([
    { order_id: 0, gross: 1 }, { reference: ' #a ', total: 2 }, { name: '#B', gross_gbp: '3' },
    { order_ref: '#', gross: Infinity }, { gross: 1 },
  ], [
    { invoice_number: 0, total: 1 }, { reference: 'a', amount: 2 }, { order_ref: ' b ', posted_gbp: 3 },
    { reference: ' ', amount: NaN },
  ]);
  assert.equal(report.ordersChecked, 3);
  assert.equal(report.bridge.accountsPosted, '£6.00');
  assert.deepEqual(report.discrepancies, []);
});

test('multiple postings and sales per normalised reference are aggregated and duplicates reported once', () => {
  const shop = [{ order_ref: '#A', gross: '0.30' }, { order_ref: 'a', gross: '0.40', refund: '0.10' }];
  const ledger = ['0.10', '0.20', '0.30'].map((amount) => ({ reference: ' A ', amount }));
  const report = reconcileShopPayouts(shop, ledger);
  assert.equal(report.ordersChecked, 1);
  assert.equal(report.ledgerEntriesChecked, 3);
  assert.deepEqual(report.duplicateLedgerRefs, ['A']);
  assert.deepEqual(report.discrepancies, []);
});

test('a zero net needs no posting, but retained fees and excess refunds leave debits', () => {
  const report = reconcileShopPayouts([
    { order_ref: 'zero', gross: 1, fee: 1 },
    { order_ref: 'fee', gross: 1, fee: '0.20', refund: 1 },
    { order_ref: 'extra', gross: 0, refund: '1.23' },
  ], []);
  assert.deepEqual(report.discrepancies, [
    { order_ref: 'FEE', type: 'missing_in_accounts', delta: '£0.20' },
    { order_ref: 'EXTRA', type: 'missing_in_accounts', delta: '£1.23' },
  ]);
  assert.equal(report.bridge.missingInAccounts, '-£1.43');
  assert.equal(report.bridge.unexplainedVariance, '£1.43');
});

test('a fee-only variance is distinguished from a posting missing both fee and refund', () => {
  const rows = ['fee', 'both'].map((order_ref) => ({ order_ref, gross: 10, fee: '0.25', refund: 1 }));
  const report = reconcileShopPayouts(rows, [{ reference: 'fee', amount: 9 }, { reference: 'both', amount: 10 }]);
  assert.deepEqual(report.discrepancies, [
    { order_ref: 'FEE', type: 'gross_posted_without_fee_split', delta: '£0.25' },
    { order_ref: 'BOTH', type: 'amount_mismatch', delta: '£1.25' },
  ]);
  assert.equal(report.bridge.unsplitGatewayFees, '£0.25');
});

test('offsetting one-penny discrepancies remain visible when the overall variance is zero', () => {
  const report = reconcileShopPayouts([{ order_ref: 'a', gross: 1 }], [
    { reference: 'a', amount: '0.99' }, { reference: 'x', amount: '0.01' },
  ]);
  assert.equal(report.bridge.unexplainedVariance, '£0.00');
  assert.equal(report.bridge.accountsOnly, '£0.01');
  assert.deepEqual(report.discrepancies, [
    { order_ref: 'A', type: 'amount_mismatch', delta: '-£0.01' },
    { order_ref: 'X', type: 'accounts_only_or_duplicate_import', delta: '£0.01' },
  ]);
});

test('prototype names are distinct references and inherited amounts cannot replace own amounts', () => {
  const refs = ['__proto__', 'prototype', 'constructor', 'toString'];
  const shop = refs.map((order_ref) => Object.freeze(Object.assign(
    Object.create({ gross_gbp: 999, fee_gbp: 1 }), { order_ref, gross: '1.00' },
  )));
  const ledger = refs.map((reference) => Object.assign(Object.create({ posted_gbp: 12 }), { reference, amount: 1 }));
  const report = reconcileShopPayouts(shop, ledger);
  assert.equal(report.ordersChecked, refs.length);
  assert.equal(report.bridge.accountsPosted, '£4.00');
  assert.deepEqual(report.discrepancies, []);
});

test('malformed collections, rows and non-scalar identifiers fail on either side', () => {
  for (const rows of [null, {}, 'abc', [null], [1], [[]], new Array(1), [{ order_ref: [1] }],
    [{ order_ref: {} }], [{ order_ref: false }], [{ order_ref: NaN }]]) {
    assert.throws(() => reconcileShopPayouts(rows, []), TypeError);
    assert.throws(() => reconcileShopPayouts([], rows), TypeError);
  }
  for (const key of ['gross', 'fee', 'refund']) {
    assert.throws(() => reconcileShopPayouts([{ order_ref: 'a', gross: 1, [key]: Infinity }], []), RangeError);
  }
  assert.throws(() => reconcileShopPayouts([], [{ reference: 'a', amount: NaN }]), RangeError);
});

test('referenced rows require an amount, with zero and optional empty fees allowed', () => {
  for (const missing of [null, undefined, '', '  ']) {
    assert.throws(() => reconcileShopPayouts([{ order_ref: 1, gross: missing }], []), /gross_gbp/);
    assert.throws(() => reconcileShopPayouts([], [{ reference: 1, amount: missing }]), /posted_gbp/);
  }
  const report = reconcileShopPayouts([{ order_id: 'a', total: 0, fee: '', refund: null }],
    new Set([{ invoice_number: 'A', total: 0 }]));
  assert.equal(report.ledgerEntriesChecked, 1);
  assert.deepEqual(report.discrepancies, []);
});

test('seeded reconciliation preserves the signed bridge and accounts for every variance exactly once', () => {
  const next = generator(0x52387aad);
  const shop = [];
  const ledger = [];
  let gross = 0n;
  let fees = 0n;
  let refunds = 0n;
  let posted = 0n;
  for (let i = 0; i < 300; i += 1) {
    const ref = 'row' + next(105);
    const sale = BigInt(next(10001));
    const fee = BigInt(next(101));
    const refund = BigInt(next(13001));
    if (next(4) > 0) {
      shop.push({ order_ref: '#' + ref, gross: formatPenceGbp(sale), fee: formatPenceGbp(fee), refund: formatPenceGbp(refund) });
      gross += sale;
      fees += fee;
      refunds += refund;
    }
    if (next(4) > 0) {
      const amount = sale - fee - refund + BigInt(next(5) - 2);
      ledger.push({ reference: ref.toUpperCase(), amount: formatPenceGbp(amount) });
      posted += amount;
    }
  }
  const report = reconcileShopPayouts(shop, ledger);
  const expected = gross - fees - refunds;
  const variance = posted - expected;
  assert.equal(report.bridge.shopGross, formatPenceGbp(gross));
  assert.equal(report.bridge.shopFees, formatPenceGbp(fees));
  assert.equal(report.bridge.shopRefunds, formatPenceGbp(refunds));
  assert.equal(report.bridge.expectedNetDeposit, formatPenceGbp(expected));
  assert.equal(report.bridge.accountsPosted, formatPenceGbp(posted));
  assert.equal(report.bridge.unexplainedVariance, formatPenceGbp(variance));
  assert.equal(report.discrepancies.reduce((sum, row) => sum + parseGbpPence(row.delta), 0n), variance);
  assert.equal(new Set(report.discrepancies.map((row) => row.order_ref)).size, report.discrepancies.length);
  const reversed = reconcileShopPayouts([...shop].reverse(), [...ledger].reverse());
  assert.deepEqual(reversed.bridge, report.bridge);
  assert.deepEqual(reversed.duplicateLedgerRefs.sort(), report.duplicateLedgerRefs.sort());
});

test('CLI rejects malformed shop CSV without emitting a partial report', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shop-payout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shop = join(dir, 'shop.csv');
  const ledger = join(dir, 'ledger.csv');
  writeFileSync(ledger, 'reference,amount\nA,10.00');
  for (const [data, error] of [
    ['order_ref,gross\nA,"10.00', /quoted/i],
    ['unrelated,gross\nA,10.00', /order_ref/],
    ['order_id,other\nA,10.00', /gross_gbp/],
    ['order_id,total\nA,98765.001', /Sub-penny/],
  ]) {
    writeFileSync(shop, data);
    const result = spawnSync(process.execPath, ['cli.mjs', shop, ledger], {
      cwd: new URL('.', import.meta.url), encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, error);
    assert.doesNotMatch(result.stderr, /98765|at .*\.mjs/);
  }
});

test('CLI requires both paths before attempting to read the shop export', () => {
  const result = spawnSync(process.execPath, ['cli.mjs', 'shop.csv'], {
    cwd: new URL('.', import.meta.url), encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Usage: uk-shop-payout-reconciler <shop\.csv> <ledger\.csv>/);
});
