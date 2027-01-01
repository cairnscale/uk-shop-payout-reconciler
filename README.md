# @cairnscale/uk-shop-payout-reconciler

Match shop payouts to ledger entries by order reference. The reconciler subtracts fees and refunds from gross sales in integer pence, then compares the result with the amount posted.

## Compare two CSV files

Use `order_ref,gross_gbp,fee_gbp,refund_gbp` for the shop export and `order_ref,posted_gbp` for the ledger. References are case insensitive and may start with `#`. Rows without a reference are ignored.

```sh
node cli.mjs shop.csv ledger.csv
npm test
```

The JSON report lists discrepancies and duplicate ledger references. Check both even when the overall variance is zero.

## Check a single order

```js
import { reconcileShopPayouts } from './index.mjs';

const report = reconcileShopPayouts(
  [{ order_ref: '#A', gross_gbp: '10.00', fee_gbp: '0.30' }],
  [{ order_ref: 'A', posted_gbp: '9.70' }]
);
console.log(report.bridge.unexplainedVariance); // £0.00
```

## Strict JSON contract

Call `run({ shopRows, ledgerRows })` with up to 1,000 rows per array. Each sale needs `order_ref` and `gross_gbp`. Each posting needs `order_ref` and `posted_gbp`. Use strings for references and supply amounts to the penny. The CSV command also accepts short column names and checks the two files against a combined 256 KiB limit.

The exported `inputSchema` and `outputSchema` reject undeclared fields. Each input and report has a separate 256 KiB limit measured as compact UTF-8 JSON.

On success, `run` returns the report. A failure returns an object such as `{ ok: false, error_code: 'UNKNOWN_PROPERTY', path: '$' }`. Paths use declared fields and row indices. Codes beginning with `OUTPUT_` identify invalid reports.

Run `npm test` for the full suite or `npm run test:pack` to check the archive and import it in a fresh consumer offline.

## GenAI Policy 2.0

Contributors used generative AI for code, tests and documentation in the pre-existing package, including this disclosure. For work funded under [NLnet’s GenAI Policy 2.0](https://nlnet.nl/foundation/policies/generativeAI/2.0/), contributors must produce all deliverables themselves and limit GenAI use to disclosed, read-only review.

The tests use synthetic orders, fees and refunds. A fixed seed produces repeatable ledger entries. The checks account for each difference once and compare the totals in integer pence. Run `npm test` to repeat these deterministic checks without a model or API key.

[Interactive check](https://cairnscale.uk/tools/order-reconciliation/) · [Shopify, WooCommerce and Stripe reconciliation guide](https://cairnscale.uk/guides/shopify-stripe-xero-reconciliation-uk/)

[cairnscale](https://cairnscale.uk/) · [MIT licence](./LICENSE) · [Citation](./CITATION.cff) · [Security](./SECURITY.md) · [Provenance](https://cairnscale.uk/trust/#verified-standing)
