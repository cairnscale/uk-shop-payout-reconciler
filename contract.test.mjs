import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  inputSchema, outputSchema, run, reconcileShopPayouts, reconcilePayoutCsv,
  parseCsv, parseGbpPence, formatPenceGbp,
} from './index.mjs';
import { checkOutput, MAX_BYTES } from './validate.mjs';

const sale = { order_ref: '#A', gross_gbp: '1.00', fee_gbp: 0.01 };
const posting = { order_ref: 'A', posted_gbp: 0.99 };
const input = { shopRows: [sale], ledgerRows: [posting] };

function reject(value, error_code, path) {
  assert.deepEqual(run(value), { ok: false, error_code, path });
}

test('the closed contract and direct API agree on exact pence without changing the input', () => {
  for (const schema of [inputSchema, outputSchema]) {
    assert.equal(schema.additionalProperties, false);
    assert.ok(Object.isFrozen(schema.properties));
  }
  assert.ok(Object.isFrozen(inputSchema.properties.shopRows.items.properties));
  const copy = structuredClone(input);
  const report = run(copy);
  assert.deepEqual(report, reconcileShopPayouts(input.shopRows, input.ledgerRows));
  assert.deepEqual(report.discrepancies, []);
  assert.equal(report.bridge.expectedNetDeposit, '£0.99');
  assert.deepEqual(copy, input);
});

test('unknown keys, missing properties and invalid row types have stable paths', () => {
  for (const value of [undefined, null, [], NaN, 'text', Object.create(input)]) reject(value, 'INVALID_TYPE', '$');
  reject({ ...input, hidden: true }, 'UNKNOWN_PROPERTY', '$');
  reject({ shopRows: [] }, 'REQUIRED_PROPERTY', '$.ledgerRows');
  reject({ ...input, ledgerRows: Array(1) }, 'INVALID_TYPE', '$.ledgerRows');
  reject({ ...input, shopRows: [{ ...sale, sale_date: '2026-02-29' }] }, 'UNKNOWN_PROPERTY', '$.shopRows[0]');
  reject({ ...input, ledgerRows: [{ ...posting, posted_on: '2028-04-31' }] }, 'UNKNOWN_PROPERTY', '$.ledgerRows[0]');
  reject({ ...input, ledgerRows: [{ order_ref: 'A' }] }, 'REQUIRED_PROPERTY', '$.ledgerRows[0].posted_gbp');
  reject({ ...input, shopRows: [{ gross_gbp: 0 }] }, 'REQUIRED_PROPERTY', '$.shopRows[0].order_ref');
  reject({ ...input, shopRows: [{ gross: 1, reference: 'A' }] }, 'UNKNOWN_PROPERTY', '$.shopRows[0]');
});

test('references and currency reject invalid types, precision and unsafe numbers', () => {
  for (const gross_gbp of [NaN, Infinity, -Infinity, null, 1n, false, [], {}]) {
    reject({ ...input, shopRows: [{ ...sale, gross_gbp }] }, 'INVALID_TYPE', '$.shopRows[0].gross_gbp');
  }
  for (const posted_gbp of [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]) {
    reject({ ...input, ledgerRows: [{ ...posting, posted_gbp }] }, 'OUT_OF_RANGE', '$.ledgerRows[0].posted_gbp');
  }
  for (const fee_gbp of [0.001, '1.005', '1,2', '1e1', '£ 1']) {
    reject({ ...input, shopRows: [{ ...sale, fee_gbp }] }, 'INVALID_FORMAT', '$.shopRows[0].fee_gbp');
  }
  for (const order_ref of ['#', '##A', '# A', ' A', 'A\nB']) {
    reject({ ...input, shopRows: [{ ...sale, order_ref }] }, 'INVALID_FORMAT', '$.shopRows[0].order_ref');
  }
  reject({ ...input, ledgerRows: [{ ...posting, order_ref: 1 }] }, 'INVALID_TYPE', '$.ledgerRows[0].order_ref');
});

test('neither entry point reads getters, proxy traps or hidden row data', () => {
  const getter = { ...sale, get gross_gbp() { assert.fail(); } };
  const proxy = new Proxy(sale, { ownKeys: assert.fail, get: assert.fail });
  const hidden = Object.defineProperty({ ...sale }, 'fee_gbp', { enumerable: false });
  for (const [row, suffix] of [[getter, '.gross_gbp'], [proxy, ''], [hidden, '.fee_gbp']]) {
    const path = '$.shopRows[0]' + suffix;
    reject({ ...input, shopRows: [row] }, 'INVALID_TYPE', '$.shopRows[0]');
    assert.throws(() => reconcileShopPayouts([row], []), { code: 'INVALID_TYPE', path });
  }
  const rows = Object.defineProperty([], 0, { enumerable: true, get: assert.fail });
  assert.throws(() => reconcileShopPayouts(rows, []), { code: 'INVALID_TYPE', path: '$.shopRows[0]' });
  for (const row of [new Date(0), new Map(), new Set()]) {
    assert.throws(() => reconcileShopPayouts([], [row]), { code: 'INVALID_TYPE', path: '$.ledgerRows[0]' });
  }
});

test('direct aliases cannot conceal duplicate columns or unrecognised keys', () => {
  for (const row of [{ ...sale, gross: 1 }, { ...sale, total: 0 }]) {
    assert.throws(() => reconcileShopPayouts([row], []),
      { error_code: 'CONFLICTING_PROPERTIES', path: '$.shopRows[0].gross_gbp' });
  }
  assert.throws(() => reconcileShopPayouts([], [{ ...posting, extra: 0 }]),
    { code: 'UNKNOWN_PROPERTY', path: '$.ledgerRows[0]' });
  assert.throws(() => reconcileShopPayouts([{ ...sale, order_ref: Number.MAX_SAFE_INTEGER + 1 }], []),
    { code: 'OUT_OF_RANGE', path: '$.shopRows[0].order_ref' });
  assert.throws(() => reconcileShopPayouts([], [{ ...posting, posted_gbp: NaN }]),
    { code: 'INVALID_TYPE', path: '$.ledgerRows[0].posted_gbp' });
});

test('the 1,000 row and 128 character limits are inclusive on both sides', () => {
  const ref = '£'.repeat(128);
  const sales = Array(1000).fill(sale);
  const postings = Array(1000).fill(posting);
  assert.equal(run({ shopRows: sales, ledgerRows: postings }).bridge.unexplainedVariance, '£0.00');
  for (const side of ['shopRows', 'ledgerRows']) {
    const row = input[side][0];
    const value = { ...input, [side]: [{ ...row, order_ref: ref }] };
    assert.equal(run(value).discrepancies.length, 2);
    value[side][0].order_ref += 'x';
    reject(value, 'PAYLOAD_TOO_LARGE', '$.' + side + '[0].order_ref');
    reject({ ...input, [side]: Array(1001).fill(row) }, 'PAYLOAD_TOO_LARGE', '$.' + side);
  }
});

test('the combined UTF-8 budget accepts exactly 256 KiB and rejects one more byte', () => {
  const shopRows = Array.from({ length: 1000 }, () => ({ order_ref: '£'.repeat(110), gross_gbp: 1 }));
  const value = { shopRows, ledgerRows: [] };
  let remaining = MAX_BYTES - Buffer.byteLength(JSON.stringify(value));
  for (const row of shopRows) {
    const count = Math.min(remaining, 18);
    row.order_ref += 'x'.repeat(count);
    remaining -= count;
  }
  assert.equal(Buffer.byteLength(JSON.stringify(value)), MAX_BYTES);
  assert.equal(run(value).bridge.shopGross, '£1000.00');
  shopRows.at(-1).order_ref += 'x';
  reject(value, 'PAYLOAD_TOO_LARGE', '$.ledgerRows');
  assert.throws(() => reconcileShopPayouts(shopRows, []), { code: 'PAYLOAD_TOO_LARGE' });
});

test('expansion during reference normalisation cannot return an oversized report', () => {
  const shopRows = Array.from({ length: 1000 }, (_, i) => ({ order_ref: 'ΐ'.repeat(96) + i, gross_gbp: 1 }));
  const value = { shopRows, ledgerRows: [] };
  assert.ok(Buffer.byteLength(JSON.stringify(value)) < MAX_BYTES);
  const failure = run(value);
  assert.equal(failure.error_code, 'OUTPUT_PAYLOAD_TOO_LARGE');
  assert.match(failure.path, /^\$\.discrepancies\[\d+\]/);
  assert.throws(() => reconcileShopPayouts(shopRows, []), { code: failure.error_code, path: failure.path });
});

test('output validation rejects invalid counts, unexpected fields and malformed deltas', () => {
  const result = run({ ...input, ledgerRows: [] });
  const check = () => checkOutput(outputSchema, result);
  result.ordersChecked = 1001;
  assert.throws(check, { code: 'OUTPUT_OUT_OF_RANGE', path: '$.ordersChecked' });
  result.ordersChecked = 1;
  result.bridge.extra = 0;
  assert.throws(check, { code: 'OUTPUT_UNKNOWN_PROPERTY', path: '$.bridge' });
  delete result.bridge.extra;
  result.discrepancies[0].delta = '£1.0';
  assert.throws(check, { code: 'OUTPUT_INVALID_FORMAT', path: '$.discrepancies[0].delta' });
  delete result.discrepancies[0].delta;
  assert.throws(check, { code: 'OUTPUT_REQUIRED_PROPERTY', path: '$.discrepancies[0].delta' });
});

test('non-numeric pence, malformed CSV, invalid options and byte expansion fail with codes', () => {
  assert.throws(() => formatPenceGbp(1), { code: 'INVALID_TYPE' });
  assert.throws(() => parseGbpPence('1,2'), { code: 'INVALID_FORMAT' });
  assert.throws(() => parseCsv('a\n"'), { code: 'INVALID_CSV' });
  assert.throws(() => parseCsv(Buffer.of(0xff)), { code: 'INVALID_ENCODING' });
  const buffer = Object.defineProperty(Buffer.of(0), 'length', { get: assert.fail });
  assert.throws(() => parseCsv(buffer), { code: 'INVALID_TYPE' });
  assert.throws(() => parseCsv('a', { get requiredColumns() { assert.fail(); } }), { code: 'INVALID_TYPE' });
  assert.throws(() => parseCsv('a', { typo: [] }), { code: 'UNKNOWN_PROPERTY' });
  assert.throws(() => parseCsv('a\n' + 'x\n'.repeat(1001)), { code: 'PAYLOAD_TOO_LARGE' });
  assert.throws(() => parseCsv('£'.repeat(MAX_BYTES / 2) + 'x'), { code: 'PAYLOAD_TOO_LARGE' });
  assert.throws(() => parseCsv('x'.repeat(300) + '\n' + '1\n'.repeat(1000)), { code: 'OUTPUT_PAYLOAD_TOO_LARGE' });
  const shop = 'order_ref,gross_gbp\nA,1.00\n';
  const ledger = 'reference,amount\nA,1.00\n';
  assert.equal(reconcilePayoutCsv(shop, ledger).bridge.unexplainedVariance, '£0.00');
  assert.throws(() => reconcilePayoutCsv(shop + ' '.repeat(MAX_BYTES - shop.length), ledger),
    { code: 'PAYLOAD_TOO_LARGE' });
});

test('CLI failures contain structured errors without paths to files or row values', t => {
  const dir = mkdtempSync(fileURLToPath(new URL('./payout-cli-', import.meta.url)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shop = join(dir, 'shop.csv');
  const ledger = join(dir, 'ledger.csv');
  writeFileSync(ledger, 'reference,amount\nA,0');
  for (const [text, code] of [
    ['order_ref,gross,unexpected\nA,0,unused', 'UNKNOWN_PROPERTY'],
    ['order_ref,gross\nA,98765.001', 'INVALID_FORMAT'],
    ['x'.repeat(MAX_BYTES + 1), 'PAYLOAD_TOO_LARGE'],
    [Buffer.of(0xff), 'INVALID_ENCODING'],
  ]) {
    writeFileSync(shop, text);
    const result = spawnSync(process.execPath, ['cli.mjs', shop, ledger], {
      cwd: new URL('.', import.meta.url), encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(JSON.parse(result.stderr).error_code, code);
    assert.doesNotMatch(result.stderr, /unexpected|98765|shop\.csv|ledger\.csv|\.mjs/);
  }
});
