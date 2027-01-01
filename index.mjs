import { ownRows, parseCsv, parseGbpPence, formatPenceGbp } from './csv.mjs';
import { inputSchema, outputSchema } from './contract.mjs';
import { MAX_BYTES, checkOutput, fail, tool, validate } from './validate.mjs';

export { inputSchema, outputSchema, parseCsv, parseGbpPence, formatPenceGbp };

const shopColumns = {
  order_ref: ['order_ref', 'order_id', 'reference', 'name'],
  gross_gbp: ['gross_gbp', 'gross', 'total'],
  fee_gbp: ['fee_gbp', 'fee'],
  refund_gbp: ['refund_gbp', 'refund'],
};
const ledgerColumns = {
  order_ref: ['order_ref', 'reference', 'invoice_number'],
  posted_gbp: ['posted_gbp', 'amount', 'total'],
};

function amount(value, path, required = true) {
  if (required && (value == null || (typeof value === 'string' && !value.trim()))) {
    fail('REQUIRED_PROPERTY', path);
  }
  if (String(value).length > 32) fail('PAYLOAD_TOO_LARGE', path, RangeError);
  return parseGbpPence(value, path);
}

function normaliseOrderRef(ref, path) {
  if (typeof ref === 'number') {
    if (!Number.isFinite(ref)) fail('INVALID_TYPE', path);
    if (!Number.isSafeInteger(ref)) fail('OUT_OF_RANGE', path, RangeError);
  }
  const value = String(ref ?? '').trim();
  if (value === '' || value === '#') return '';
  const error = validate(inputSchema.properties.shopRows.items.properties.order_ref, value);
  if (error) fail(error.code, path);
  return value.replace(/^#/, '').toUpperCase();
}

export const run = tool(inputSchema, outputSchema, ({ shopRows, ledgerRows }) => calculate(shopRows, ledgerRows));

export function reconcilePayoutCsv(shop, ledger) {
  if (typeof shop !== 'string' || typeof ledger !== 'string') fail('INVALID_TYPE', '$');
  if (Buffer.byteLength(shop) + Buffer.byteLength(ledger) > MAX_BYTES) fail('PAYLOAD_TOO_LARGE', '$', RangeError);
  const shopRows = parseCsv(shop, {
    requiredColumns: [shopColumns.order_ref, shopColumns.gross_gbp],
    allowedColumns: Object.values(shopColumns).flat(),
  });
  const ledgerRows = parseCsv(ledger, {
    requiredColumns: [ledgerColumns.order_ref, ledgerColumns.posted_gbp],
    allowedColumns: Object.values(ledgerColumns).flat(),
  });
  return reconcileShopPayouts(shopRows, ledgerRows);
}

/**
 * Reconcile gross sales, fees and refunds against ledger entries in integer pence.
 */
export function reconcileShopPayouts(shopRows, ledgerRows) {
  // ownRows counts both arrays, including the brackets.
  const budget = { remaining: MAX_BYTES - '{"shopRows":[],"ledgerRows":[]}'.length + 4 };
  const sales = ownRows(shopRows, '$.shopRows', shopColumns, budget);
  const postings = ownRows(ledgerRows, '$.ledgerRows', ledgerColumns, budget);
  return checkOutput(outputSchema, calculate(sales, postings));
}

function calculate(sales, postings) {
  const shopMap = new Map();
  let shopGross = 0n;
  let shopFees = 0n;
  let shopRefunds = 0n;

  for (const [index, entry] of sales.entries()) {
    // Ignore inherited fees and refunds when the optional columns are absent.
    const row = { __proto__: null, ...entry };
    const path = '$.shopRows[' + index + ']';
    const ref = normaliseOrderRef(row.order_ref, path + '.order_ref');
    if (!ref) continue;
    const gross = amount(row.gross_gbp, path + '.gross_gbp');
    const fee = amount(row.fee_gbp, path + '.fee_gbp', false);
    const refund = amount(row.refund_gbp, path + '.refund_gbp', false);
    const netExpected = gross - fee - refund;

    shopGross += gross;
    shopFees += fee;
    shopRefunds += refund;

    const prev = shopMap.get(ref) ?? { count: 0, gross: 0n, fee: 0n, refund: 0n, expectedNet: 0n };
    shopMap.set(ref, {
      count: prev.count + 1,
      gross: prev.gross + gross,
      fee: prev.fee + fee,
      refund: prev.refund + refund,
      expectedNet: prev.expectedNet + netExpected,
    });
  }

  const ledgerMap = new Map();
  let ledgerPosted = 0n;
  const duplicateLedgerRefs = [];

  for (const [index, row] of postings.entries()) {
    const path = '$.ledgerRows[' + index + ']';
    const ref = normaliseOrderRef(row.order_ref, path + '.order_ref');
    if (!ref) continue;
    const posted = amount(row.posted_gbp, path + '.posted_gbp');
    ledgerPosted += posted;
    const prev = ledgerMap.get(ref) ?? { count: 0, posted: 0n };
    if (prev.count >= 1) duplicateLedgerRefs.push(ref);
    ledgerMap.set(ref, { count: prev.count + 1, posted: prev.posted + posted });
  }

  const discrepancies = [];
  let missingInAccounts = 0n;
  let unsplitFees = 0n;
  let accountsOnly = 0n;

  for (const [ref, shop] of shopMap) {
    const acc = ledgerMap.get(ref);
    if (!acc) {
      if (shop.expectedNet === 0n) continue; // A retained fee still needs booking after a full refund.
      missingInAccounts += shop.expectedNet;
      discrepancies.push({ order_ref: ref, type: 'missing_in_accounts', delta: formatPenceGbp(-shop.expectedNet) });
      continue;
    }
    if (acc.posted !== shop.expectedNet) {
      if (acc.posted === shop.gross - shop.refund && shop.fee > 0n) {
        unsplitFees += shop.fee;
        discrepancies.push({ order_ref: ref, type: 'gross_posted_without_fee_split', delta: formatPenceGbp(acc.posted - shop.expectedNet) });
      } else {
        discrepancies.push({ order_ref: ref, type: 'amount_mismatch', delta: formatPenceGbp(acc.posted - shop.expectedNet) });
      }
    }
  }

  for (const [ref, acc] of ledgerMap) {
    if (!shopMap.has(ref)) {
      accountsOnly += acc.posted;
      discrepancies.push({ order_ref: ref, type: 'accounts_only_or_duplicate_import', delta: formatPenceGbp(acc.posted) });
    }
  }

  return {
    ordersChecked: shopMap.size,
    ledgerEntriesChecked: postings.length,
    duplicateLedgerRefs: [...new Set(duplicateLedgerRefs)],
    discrepancies,
    bridge: {
      shopGross: formatPenceGbp(shopGross),
      shopFees: formatPenceGbp(shopFees),
      shopRefunds: formatPenceGbp(shopRefunds),
      expectedNetDeposit: formatPenceGbp(shopGross - shopFees - shopRefunds),
      accountsPosted: formatPenceGbp(ledgerPosted),
      missingInAccounts: formatPenceGbp(missingInAccounts),
      unsplitGatewayFees: formatPenceGbp(unsplitFees),
      accountsOnly: formatPenceGbp(accountsOnly),
      unexplainedVariance: formatPenceGbp(ledgerPosted - (shopGross - shopFees - shopRefunds)),
    },
  };
}
