import { amount, choice, input, integer, list, object, pounds, text } from './schema.mjs';

const rowLimit = 1000;
const reference = { ...text(128), pattern: '^#?[^#\\s\\p{Cc}](?:[^\\p{Cc}]*[^\\s\\p{Cc}])?$' };
const shop = object({
  order_ref: reference,
  gross_gbp: amount(),
  fee_gbp: amount(),
  refund_gbp: amount(),
}, ['order_ref', 'gross_gbp']);
const ledger = object({ order_ref: reference, posted_gbp: amount() });
export const inputSchema = input('uk-shop-payout-reconciler', {
  shopRows: list(shop, rowLimit),
  ledgerRows: list(ledger, rowLimit),
});

const discrepancy = object({
  order_ref: text(384),
  type: choice('missing_in_accounts', 'gross_posted_without_fee_split',
    'amount_mismatch', 'accounts_only_or_duplicate_import'),
  delta: pounds,
});
export const outputSchema = object({
  ordersChecked: integer(rowLimit),
  ledgerEntriesChecked: integer(rowLimit),
  duplicateLedgerRefs: list(text(384), rowLimit),
  discrepancies: list(discrepancy, rowLimit * 2),
  bridge: object({
    shopGross: pounds,
    shopFees: pounds,
    shopRefunds: pounds,
    expectedNetDeposit: pounds,
    accountsPosted: pounds,
    missingInAccounts: pounds,
    unsplitGatewayFees: pounds,
    accountsOnly: pounds,
    unexplainedVariance: pounds,
  }),
});
