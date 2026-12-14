import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// The editor's chrome CSS lives in a template string in editor.ts, which pulls
// in vditor and the DOM; read the rules as text instead of importing it.
const source = readFileSync(path.join(process.cwd(), 'src/webview/editor.ts'), 'utf8').replace(/\r\n/g, '\n');

/** Body of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const start = source.indexOf(`\n${selector} {\n`);
  assert.ok(start >= 0, `rule ${selector} not found`);
  const open = source.indexOf('{', start);
  return source.slice(open + 1, source.indexOf('}', open));
}

test('a table is as wide as its content but never wider than the page', () => {
  const table = rule('.vditor-reset table');
  assert.match(table, /width: fit-content !important;/);
  assert.match(table, /max-width: 100% !important;/);
  // max-content kept every long cell on one line and scrolled the table.
  assert.doesNotMatch(table, /max-content/);
});

test('cells wrap their text instead of vditor\'s nowrap', () => {
  const cells = rule('.vditor-reset table tr > :is(td, th)');
  assert.match(cells, /white-space: normal;/);
  assert.match(cells, /word-break: keep-all;/);
  // anywhere on the whole cell would let the layout chop short cells letter by letter.
  assert.match(cells, /overflow-wrap: break-word;/);
  // Only links and code may break anywhere.
  assert.match(rule('.vditor-reset table tr > :is(td, th) :is(a, code, [data-type="a"], [data-type="code"])'), /overflow-wrap: anywhere;/);
});

test('headers are left-aligned unless the markdown sets an alignment', () => {
  assert.match(rule('.vditor-reset th:not([align])'), /text-align: start;/);
});

test('row backgrounds stay pinned transparent (content theme, v0.1.44)', () => {
  assert.match(rule('.vditor-reset table tr,\n.vditor-reset table tbody tr:nth-child(2n)'), /background: transparent !important;/);
});
