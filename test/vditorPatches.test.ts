import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { applyVditorPatches, VDITOR_PATCHES } from '../scripts/vditor-patches.mjs';

const vditorDist = createRequire(__filename).resolve('vditor/dist/index.js');
const patched = applyVditorPatches(readFileSync(vditorDist, 'utf8'));

/** The source of `var <name> = function ...};` in the patched bundle. */
function functionSource(source: string, name: string): string {
  const start = source.indexOf(`var ${name} = function`);
  assert.ok(start >= 0, `${name} not found`);
  const end = source.indexOf('\n};\n', start);
  return source.slice(start, end + 3);
}

test('every vditor patch matches the installed vditor exactly once', () => {
  for (const patch of VDITOR_PATCHES) {
    assert.ok(patched.includes(patch.replace), patch.name);
    assert.ok(!patched.includes(patch.find), `${patch.name}: original code left behind`);
  }
});

test('a patch whose code is missing or repeated fails the build', () => {
  const [first] = VDITOR_PATCHES;
  assert.throws(() => applyVditorPatches('nothing here'), /found 0/);
  assert.throws(() => applyVditorPatches(first.find + first.find), /found 2/);
});

// ---- codeRender ----------------------------------------------------------

const NBSP = String.fromCharCode(0xa0);

class FakeClassList {
  constructor(private readonly names: string[]) {}
  contains(name: string) {
    return this.names.includes(name);
  }
}

interface FakeNode {
  className?: string;
  innerHTML?: string;
  value?: string;
  children: FakeNode[];
  insertAdjacentElement(where: string, node: FakeNode): void;
}

function fakeNode(): FakeNode {
  return {
    children: [],
    insertAdjacentElement(_where, node) {
      this.children.unshift(node);
    },
  };
}

function runCodeRender(text: string) {
  const inserted: FakeNode[] = [];
  const code = {
    textContent: text,
    get innerText(): string {
      throw new Error('innerText forces a layout of the whole editor');
    },
    classList: new FakeClassList(['language-js']),
    parentElement: { classList: new FakeClassList([]) },
    style: { maxHeight: '' },
    before(node: FakeNode) {
      inserted.push(node);
    },
    insertAdjacentHTML() {},
  };
  const container = {
    classList: new FakeClassList(['vditor-ir__preview']),
    querySelectorAll: () => [code],
  };
  const fakeDocument = { getElementById: () => null, createElement: () => fakeNode() };
  const fakeWindow = { outerHeight: 900, VditorI18n: { copy: 'copy', copied: 'copied' } };
  const codeRender = new Function(
    'document',
    'window',
    '_util_code160to32__WEBPACK_IMPORTED_MODULE_1__',
    '_constants__WEBPACK_IMPORTED_MODULE_0__',
    `${functionSource(patched, 'codeRender')}\nreturn codeRender;`
  )(fakeDocument, fakeWindow, { X: (value: string) => value.split(NBSP).join(' ') }, { g: { ZWSP: String.fromCharCode(0x200b) } });
  codeRender(container);
  return { inserted, code };
}

test('codeRender takes the copy text from textContent without reading innerText', () => {
  const { inserted, code } = runCodeRender(`line one\n\tline two${NBSP}end\n\nlast\n`);
  assert.equal(inserted.length, 1);
  const copy = inserted[0];
  assert.equal(copy.className, 'vditor-copy');
  // code160to32 is stubbed here (it turns no-break spaces into spaces); that the
  // copy text matches the innerText one in a real webview was checked by
  // comparing builds before and after the patch in Chromium.
  assert.equal(copy.children[0].value, 'line one\n\tline two end\n\nlast');
  assert.equal(code.style.maxHeight, '860px');
});

// ---- addScript -----------------------------------------------------------

interface FakeScript {
  src?: string;
  id?: string;
  async?: boolean;
  onload?: () => void;
  onerror?: (event: unknown) => void;
  remove(): void;
}

function fakeScriptDocument() {
  const head: FakeScript[] = [];
  return {
    head: {
      appendChild(script: FakeScript) {
        head.push(script);
      },
    },
    scripts: head,
    createElement(): FakeScript {
      return {
        remove() {
          head.splice(head.indexOf(this), 1);
        },
      };
    },
    getElementById(id: string) {
      return head.find((script) => script.id === id) ?? null;
    },
  };
}

function loadAddScript(doc: ReturnType<typeof fakeScriptDocument>) {
  // The pending map comes from the patched bundle too: a patch that forgot it
  // would throw here as it would in the webview.
  const pending = 'var addScriptPending = {};\n';
  assert.ok(patched.includes(pending));
  const source = `${pending}${functionSource(patched, 'addScript')}\n${functionSource(patched, 'addScriptOnce')}`;
  return new Function('document', `${source}\nreturn addScript;`)(doc) as (
    path: string,
    id: string
  ) => Promise<boolean>;
}

test('addScript loads a script once for calls made while it is loading', async () => {
  const doc = fakeScriptDocument();
  const addScript = loadAddScript(doc);
  const calls = Array.from({ length: 300 }, () => addScript('/hljs.js', 'vditorHljsScript'));
  assert.equal(doc.scripts.length, 1, 'one <script> for 300 calls');
  let settled = 0;
  calls.forEach((call) => void call.then(() => settled++));
  await Promise.resolve();
  assert.equal(settled, 0, 'nobody resolves before the script loaded');

  doc.scripts[0].onload?.();
  await Promise.all(calls);
  assert.equal(settled, 300);
  assert.equal(doc.getElementById('vditorHljsScript'), doc.scripts[0]);

  assert.equal(await addScript('/hljs.js', 'vditorHljsScript'), true);
  assert.equal(doc.scripts.length, 1, 'a loaded script is not added again');
});

test('addScript keeps separate scripts apart and retries after a failed load', async () => {
  const doc = fakeScriptDocument();
  const addScript = loadAddScript(doc);
  const lute = addScript('/lute.js', 'vditorLuteScript');
  const hljs = addScript('/hljs.js', 'vditorHljsScript');
  assert.equal(doc.scripts.length, 2);

  const again = addScript('/hljs.js', 'vditorHljsScript');
  doc.scripts[1].onerror?.('offline');
  await assert.rejects(hljs);
  await assert.rejects(again);

  const otherPath = addScript('/hljs-2.js', 'vditorHljsScript');
  assert.equal(doc.scripts.length, 3, 'the same id with another path is its own load');
  doc.scripts[2].onload?.();
  assert.equal(await otherPath, true);
  doc.scripts[2].id = undefined;
  doc.scripts.splice(2, 1);

  const retry = addScript('/hljs.js', 'vditorHljsScript');
  assert.equal(doc.scripts.length, 3, 'a failed load is tried again');
  doc.scripts[2].onload?.();
  doc.scripts[0].onload?.();
  assert.equal(await retry, true);
  assert.equal(await lute, true);
});

// ---- highlightRender -------------------------------------------------------

class FakeIntersectionObserver {
  static all: FakeIntersectionObserver[] = [];
  observed = new Set<unknown>();
  constructor(
    readonly callback: (entries: { target: unknown; isIntersecting: boolean }[]) => void,
    readonly options: { root: unknown; rootMargin: string }
  ) {
    FakeIntersectionObserver.all.push(this);
  }
  observe(target: unknown) {
    this.observed.add(target);
  }
  unobserve(target: unknown) {
    this.observed.delete(target);
  }
  fire(target: unknown, isIntersecting: boolean) {
    this.callback([{ target, isIntersecting }]);
  }
}

function loadHighlightWhenVisible() {
  const source =
    'var highlightObservers = new WeakMap();\nvar highlightPending = new WeakMap();\n' +
    functionSource(patched, 'highlightWhenVisible');
  assert.ok(patched.includes(source), 'helper and its maps are in the patched bundle');
  FakeIntersectionObserver.all = [];
  return new Function('IntersectionObserver', `${source}\nreturn highlightWhenVisible;`)(FakeIntersectionObserver) as (
    block: unknown,
    highlight: (block: unknown) => void
  ) => void;
}

function fakeBlock(scroller: object | null) {
  return { isConnected: true, closest: (selector: string) => (selector === '.vditor-ir .vditor-reset' ? scroller : null) };
}

test('highlightRender passes each block through highlightWhenVisible', () => {
  const render = functionSource(patched, 'highlightRender');
  assert.match(render, /forEach\(function \(codeBlock\) \{ highlightWhenVisible\(codeBlock, function \(block\) \{/);
});

test('IR code blocks are highlighted only once they come near the visible area', () => {
  const highlightWhenVisible = loadHighlightWhenVisible();
  const scroller = {};
  const near = fakeBlock(scroller);
  const far = fakeBlock(scroller);
  const done: unknown[] = [];
  highlightWhenVisible(near, (block) => done.push(block));
  highlightWhenVisible(far, (block) => done.push(block));
  assert.deepEqual(done, [], 'nothing is highlighted up front');

  assert.equal(FakeIntersectionObserver.all.length, 1, 'one observer per editor');
  const [observer] = FakeIntersectionObserver.all;
  assert.equal(observer.options.root, scroller);
  assert.equal(observer.options.rootMargin, '1000px 0px');

  observer.fire(near, true);
  observer.fire(far, false);
  assert.deepEqual(done, [near]);
  assert.ok(!observer.observed.has(near) && observer.observed.has(far));

  observer.fire(far, true);
  observer.fire(far, true);
  assert.deepEqual(done, [near, far], 'each block is highlighted once');
});

test('a block re-rendered away before it shows is not highlighted', () => {
  const highlightWhenVisible = loadHighlightWhenVisible();
  const block = fakeBlock({});
  const done: unknown[] = [];
  highlightWhenVisible(block, (b) => done.push(b));
  block.isConnected = false;
  FakeIntersectionObserver.all[0].fire(block, true);
  assert.deepEqual(done, []);
});

test('code outside the IR editor is highlighted right away', () => {
  const highlightWhenVisible = loadHighlightWhenVisible();
  const block = fakeBlock(null);
  const done: unknown[] = [];
  highlightWhenVisible(block, (b) => done.push(b));
  assert.deepEqual(done, [block]);
  assert.equal(FakeIntersectionObserver.all.length, 0);
});

test('the patched vditor bundle still parses', () => {
  assert.doesNotThrow(() => new Function(patched));
});

test('the block being edited is highlighted at once', () => {
  const highlightWhenVisible = loadHighlightWhenVisible();
  const block = {
    isConnected: true,
    closest: (selector: string) => (selector === '.vditor-ir .vditor-reset' || selector === '.vditor-ir__node--expand' ? {} : null),
  };
  const done: unknown[] = [];
  highlightWhenVisible(block, (b) => done.push(b));
  assert.deepEqual(done, [block]);
});

test('blocks replaced before they came into view are let go', async () => {
  const highlightWhenVisible = loadHighlightWhenVisible();
  const scroller = {};
  const old = Array.from({ length: 5 }, () => fakeBlock(scroller));
  old.forEach((block) => highlightWhenVisible(block, () => assert.fail('a replaced block was highlighted')));
  const [observer] = FakeIntersectionObserver.all;
  assert.equal(observer.observed.size, 5);
  // A re-render replaces them all, then renders the new blocks.
  old.forEach((block) => (block.isConnected = false));
  const fresh = fakeBlock(scroller);
  highlightWhenVisible(fresh, () => {});
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([...observer.observed], [fresh]);
  observer.fire(old[0], true);
});

test('highlightRender highlights an IR block only once the observer sees it', async () => {
  const highlightWhenVisible = loadHighlightWhenVisible();
  const scroller = {};
  const classes = new Set(['language-js']);
  const block = {
    ...fakeBlock(scroller),
    className: 'language-js',
    textContent: 'const a = 1;',
    innerHTML: 'const a = 1;',
    parentElement: { classList: new FakeClassList([]) },
    classList: { contains: (name: string) => classes.has(name), add: (name: string) => classes.add(name) },
  };
  const element = { querySelectorAll: () => [block] };
  const hljs = {
    getLanguage: () => true,
    highlight: (text: string) => ({ value: `<span class="hljs-keyword">${text}</span>` }),
  };
  const highlightRender = new Function(
    'document',
    'window',
    'highlightWhenVisible',
    '_constants__WEBPACK_IMPORTED_MODULE_0__',
    '_util_addScript__WEBPACK_IMPORTED_MODULE_2__',
    '_util_addStyle__WEBPACK_IMPORTED_MODULE_1__',
    `${functionSource(patched, 'highlightRender')}\nreturn highlightRender;`
  )(
    { getElementById: () => null },
    { hljs },
    highlightWhenVisible,
    { g: { CDN: '', CODE_THEME: ['github'] } },
    { G: () => Promise.resolve(true) },
    { c: () => {} }
  );
  highlightRender({ style: 'github', defaultLang: '' }, element, '/cdn');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(block.innerHTML, 'const a = 1;', 'not highlighted before it is seen');
  FakeIntersectionObserver.all[0].fire(block, true);
  assert.equal(block.innerHTML, '<span class="hljs-keyword">const a = 1;</span>');
  assert.ok(classes.has('hljs'));
});

test('a waiting block that gets edited is highlighted once, not again when it shows', () => {
  const highlightWhenVisible = loadHighlightWhenVisible();
  const scroller = {};
  let expanded = false;
  const block = {
    isConnected: true,
    closest: (selector: string) =>
      selector === '.vditor-ir .vditor-reset' ? scroller : selector === '.vditor-ir__node--expand' && expanded ? {} : null,
  };
  const done: unknown[] = [];
  highlightWhenVisible(block, (b) => done.push(b));
  expanded = true;
  highlightWhenVisible(block, (b) => done.push(b));
  FakeIntersectionObserver.all[0].fire(block, true);
  assert.deepEqual(done, [block]);
});
