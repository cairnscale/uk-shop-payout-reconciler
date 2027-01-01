#!/usr/bin/env node
import { reconcilePayoutCsv } from './index.mjs';
import { readInput } from './validate.mjs';

const [shop, ledger] = process.argv.slice(2);
if (process.argv.length !== 4) {
  console.error('Usage: uk-shop-payout-reconciler <shop.csv> <ledger.csv>');
  process.exitCode = 1;
} else {
  try {
    console.log(JSON.stringify(reconcilePayoutCsv(readInput(shop), readInput(ledger)), null, 2));
  } catch (error) {
    const failure = error.error_code
      ? { ok: false, error_code: error.error_code, path: error.path, message: error.message }
      : { ok: false, error_code: 'HANDLER_FAILED', path: '$' };
    console.error(JSON.stringify(failure));
    process.exitCode = 1;
  }
}
