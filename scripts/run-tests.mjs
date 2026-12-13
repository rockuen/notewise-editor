// Bundles test/*.test.ts (with `vscode` swapped for test/mocks/vscode.ts) and
// runs them with Node's built-in test runner.
import { spawnSync } from 'node:child_process';
import { readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';
import { vditorPatchPlugin } from './vditor-patches.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const testDir = join(root, 'test');
const outDir = join(root, 'node_modules', '.cache', 'notewise-tests');

// tsup globs its entries, so they must be relative with forward slashes.
process.chdir(root);
const entries = (await readdir(testDir)).filter((name) => name.endsWith('.test.ts')).map((name) => `test/${name}`);
await rm(outDir, { recursive: true, force: true });
await build({
  config: false,
  silent: true,
  entry: entries,
  outDir,
  format: ['cjs'],
  platform: 'node',
  target: 'node20',
  // node:test has no unprefixed name.
  removeNodeProtocol: false,
  sourcemap: 'inline',
  splitting: false,
  clean: false,
  dts: false,
  noExternal: [/.*/],
  // Tests see vditor as the webview bundle does.
  esbuildPlugins: [vditorPatchPlugin()],
  esbuildOptions(options) {
    options.alias = { vscode: join(testDir, 'mocks', 'vscode.ts') };
    // esbuild captured the working directory when tsup was imported.
    options.absWorkingDir = root;
  },
});

const bundles = (await readdir(outDir)).filter((name) => name.endsWith('.test.js')).map((name) => join(outDir, name));
const result = spawnSync(process.execPath, ['--enable-source-maps', '--test', ...bundles], { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 1);
