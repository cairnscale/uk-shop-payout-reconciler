# Contributing to @cairnscale/uk-shop-payout-reconciler

Contributions, bug reports and UK statutory edge-case tests are welcome under the MIT Licence.

## Rules

1. Keep zero external runtime dependencies (Node.js standard library only).
2. Keep all GBP calculations in exact integer pence (`BigInt`) with zero floating-point drift.
3. Add or update deterministic test coverage in `test.mjs` and verify `node --test test.mjs` passes before opening a pull request.
4. Use clear British English documentation with zero tracking or telemetry.