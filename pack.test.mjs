import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('.', import.meta.url)));
const name = '@cairnscale/uk-shop-payout-reconciler';
const files = ['CITATION.cff', 'SECURITY.md', 'cli.mjs', 'contract.mjs', 'csv.mjs', 'index.mjs', 'schema.mjs', 'validate.mjs'];

// Standalone checkouts have no sibling packages. In the combined source
// tree compare both schemas with the connector used by the host.
const reference = new URL('../monid-connectors/', import.meta.url);
if (existsSync(reference)) {
  test('the exported input and output schemas match the connector', async () => {
    const connector = await import(new URL('schemas/uk-shop-payout-reconciler.schema.mjs', reference));
    const api = await import('./index.mjs');
    assert.equal(api.inputSchema.tool, connector.inputSchema.tool);
    assert.deepEqual(api.inputSchema, connector.inputSchema);
    assert.deepEqual(api.outputSchema, connector.outputSchema);
  });
}

test('offline tarball contains only the declared files and runs in a fresh consumer', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json')));
  assert.equal(manifest.name, name);
  assert.deepEqual(manifest.files, files);
  const expected = [...files, 'LICENSE', 'README.md', 'package.json'].sort();
  const out = mkdtempSync(join(root, '.pack-'));
  try {
    const cli = process.env.npm_execpath ?? (process.platform === 'win32'
      ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null);
    const [archive] = JSON.parse(execFileSync(cli ? process.execPath : 'npm', [
      ...(cli ? [cli] : []), 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', out,
    ], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, npm_config_cache: join(out, 'cache'), npm_config_update_notifier: 'false' },
    }));
    assert.match(archive.filename, /^[\w.-]+\.tgz$/);
    assert.deepEqual(archive.files.map(file => file.path).sort(), expected);
    const tarball = join(out, archive.filename);
    const listing = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' });
    assert.deepEqual(listing.trimEnd().split(/\r?\n/).sort(), expected.map(path => 'package/' + path));
    const installed = join(out, 'node_modules', name);
    mkdirSync(installed, { recursive: true });
    execFileSync('tar', ['-xzf', tarball, '-C', installed, '--strip-components=1']);
    for (const path of expected) {
      const text = readFileSync(join(installed, path), 'utf8');
      assert.doesNotMatch(text, /(?:\b[a-z]:[\\/]|file:\/\/\/|(?:^|[\s'"(])\/(?:Users|home|tmp|private|var|mnt|opt|root|Volumes)\/)/im);
    }
    const probe = [
      "import assert from 'node:assert/strict';",
      "import { fileURLToPath } from 'node:url';",
      "import { run, inputSchema, outputSchema } from '" + name + "';",
      "assert.equal(fileURLToPath(import.meta.resolve('" + name + "')), process.argv[2]);",
      "assert.equal(inputSchema.additionalProperties, false);",
      "assert.equal(outputSchema.additionalProperties, false);",
      "assert.deepEqual(await run({ extra: true }), { ok: false, error_code: 'UNKNOWN_PROPERTY', path: '$' });",
      "assert.equal(run({ shopRows: [{ order_ref: 'A', gross_gbp: 1 }], ledgerRows: [] }).bridge.missingInAccounts, '£1.00');",
    ].join('\n');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '--eval', probe, 'probe', join(installed, 'index.mjs')], {
      cwd: out, encoding: 'utf8', env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
    });
    assert.equal(stdout, '');
  } finally {
    assert.equal(dirname(realpathSync(out)), root);
    rmSync(out, { recursive: true, force: true });
  }
});
