import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { cellRect, cellsToHtml, cellsToTsv } from '../src/webview/tableCellSelection';

test('the rectangle between two cells does not depend on drag direction', () => {
  const expected = { top: 1, bottom: 3, left: 0, right: 2 };
  assert.deepEqual(cellRect({ row: 1, col: 0 }, { row: 3, col: 2 }), expected);
  assert.deepEqual(cellRect({ row: 3, col: 2 }, { row: 1, col: 0 }), expected);
  assert.deepEqual(cellRect({ row: 1, col: 2 }, { row: 3, col: 0 }), expected);
  assert.deepEqual(cellRect({ row: 2, col: 1 }, { row: 2, col: 1 }), { top: 2, bottom: 2, left: 1, right: 1 });
});

test('cells copy as tab-separated rows, the way a spreadsheet copies them', () => {
  assert.equal(cellsToTsv([['항목', '수량'], ['연필', '3']]), '항목\t수량\r\n연필\t3\r\n');
  assert.equal(cellsToTsv([['', 'b']]), '\tb\r\n');
});

test('a cell with a tab, line break or quote is quoted so it stays one cell', () => {
  assert.equal(cellsToTsv([['줄\n바꿈', 'a\tb', '말 "인용"', '평문']]), '"줄\n바꿈"\t"a\tb"\t"말 ""인용"""\t평문\r\n');
});

test('cells copy as an HTML table too, escaped, with header rows as th', () => {
  assert.equal(
    cellsToHtml([['이름', '값'], ['<b>', 'a & "b"\n둘째 줄']], 1),
    '<table><tr><th>이름</th><th>값</th></tr><tr><td>&lt;b&gt;</td><td>a &amp; &quot;b&quot;<br>둘째 줄</td></tr></table>',
  );
  assert.equal(cellsToHtml([['x']]), '<table><tr><td>x</td></tr></table>');
});

test('the editor attaches the cell selection and detaches it on destroy', () => {
  const source = readFileSync(path.join(process.cwd(), 'src/webview/editor.ts'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(source, /detachTableCellSelection = attachTableCellSelection\(parent\);/);
  assert.match(source, /detachTableCellSelection\?\.\(\);\n\s+detachTableCellSelection = undefined;/);
});

test('the highlight never touches the editable DOM (vditor saves what it finds there)', () => {
  const source = readFileSync(path.join(process.cwd(), 'src/webview/tableCellSelection.ts'), 'utf8');
  // Only a <style> element in <head>; no class, attribute or inline style on cells.
  assert.doesNotMatch(source, /classList\.(add|toggle)|setAttribute|\.style\.|dataset\./);
  assert.match(source, /document\.head\.appendChild\(style\)/);
});
