import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { test } from 'node:test';
import { installLuteStrikethroughPatch, isStrikethrough1Off, patchLuteFactory } from '../src/webview/lutePatch';

const SINGLE_TILDE_MARKER = '<span class="vditor-ir__marker">~</span>';

/** `<s>` elements in vditor IR markup. */
function strikeCount(html: string): number {
  return html.split('<s ').length - 1 + html.split('<s>').length - 1;
}

type Listener = (event: { target: unknown }) => void;

function fakeDocument() {
  const listeners = new Set<Listener>();
  return {
    listeners,
    addEventListener(type: string, listener: Listener, capture?: boolean) {
      assert.equal(type, 'load');
      assert.equal(capture, true, 'must capture: the script element runs its own onload right after');
      listeners.add(listener);
    },
    removeEventListener(_type: string, listener: Listener) {
      listeners.delete(listener);
    },
    fireLoad(nodeName: string) {
      for (const listener of [...listeners]) listener({ target: { nodeName } });
    },
  };
}

function fakeLute() {
  const calls: boolean[] = [];
  const factory = {
    New: () => ({ SetGFMStrikethrough1: (enable: boolean) => calls.push(enable) }),
  };
  return { factory, calls };
}

test('nothing to wrap until lute is loaded', () => {
  assert.equal(patchLuteFactory(undefined), false);
  assert.equal(patchLuteFactory({}), false);
  assert.equal(isStrikethrough1Off(undefined), false);
});

test('every new instance has single-tilde strikethrough off; wrapping twice is a no-op', () => {
  const { factory, calls } = fakeLute();
  assert.equal(patchLuteFactory(factory), true);
  assert.equal(patchLuteFactory(factory), true);
  const instance = factory.New();
  assert.deepEqual(calls, [false]);
  assert.equal(isStrikethrough1Off(instance), true);
  assert.equal(isStrikethrough1Off({}), false);
});

test('lute already loaded: wrapped at once, no listener left behind', () => {
  const { factory } = fakeLute();
  const doc = fakeDocument();
  installLuteStrikethroughPatch({ Lute: factory }, doc as unknown as Document);
  assert.equal(doc.listeners.size, 0);
  assert.equal(isStrikethrough1Off(factory.New()), true);
});

test('lute not loaded yet: wrapped on its script load event, then the listener goes', () => {
  const host: { Lute?: unknown } = {};
  const doc = fakeDocument();
  installLuteStrikethroughPatch(host, doc as unknown as Document);
  installLuteStrikethroughPatch(host, doc as unknown as Document);
  assert.equal(doc.listeners.size, 1, 'one listener per document');

  const { factory } = fakeLute();
  host.Lute = factory;
  doc.fireLoad('IMG');
  assert.equal(doc.listeners.size, 1, 'other resources do not count');
  doc.fireLoad('SCRIPT');
  assert.equal(doc.listeners.size, 0);
  assert.equal(isStrikethrough1Off(factory.New()), true);
});

// The real engine, created the way vditor creates it (setLute right after the
// script loads), renders a single `~` literally on the very first render.
test('vditor + real lute: single ~ stays text, ~~ still strikes through, from the first render', () => {
  const g = globalThis as { window?: unknown; Lute?: { New(): { Md2VditorIRDOM(md: string): string } } };
  g.window = globalThis;
  const doc = fakeDocument();
  installLuteStrikethroughPatch(g, doc as unknown as Document);
  assert.equal(doc.listeners.size, 1);

  const root = process.cwd();
  const load = createRequire(path.join(root, 'package.json'));
  load(path.join(root, 'node_modules', 'vditor', 'dist', 'js', 'lute', 'lute.min.js'));
  assert.ok(g.Lute, 'lute.min.js defines window.Lute');

  // Control: without the wrapper, this lute does strike single tildes through.
  const md = 'Ranges 8~10°C (4~7) and ~one~ stay; ~~two~~ goes.\n';
  const unpatched = g.Lute.New().Md2VditorIRDOM(md);
  assert.equal(strikeCount(unpatched), 3);
  assert.ok(unpatched.includes(SINGLE_TILDE_MARKER));

  doc.fireLoad('SCRIPT');
  const { setLute } = require('../node_modules/vditor/src/ts/markdown/setLute') as {
    setLute(options: Record<string, unknown>): { Md2VditorIRDOM(md: string): string };
  };
  const lute = setLute({
    autoSpace: false,
    gfmAutoLink: true,
    codeBlockPreview: true,
    emojiSite: '',
    emojis: {},
    fixTermTypo: false,
    footnotes: true,
    headingAnchor: false,
    inlineMathDigit: true,
    linkBase: '',
    linkPrefix: '',
    listStyle: false,
    mark: false,
    mathBlockPreview: true,
    paragraphBeginningSpace: false,
    sanitize: true,
    toc: false,
  });
  assert.equal(isStrikethrough1Off(lute), true);
  const html = lute.Md2VditorIRDOM(md);
  assert.equal(strikeCount(html), 1, 'only ~~two~~');
  assert.ok(!html.includes(SINGLE_TILDE_MARKER));
  assert.match(html, /8~10°C \(4~7\)/);
  assert.match(html, /~one~/);
  assert.ok(html.includes('<span class="vditor-ir__marker">~~</span><s data-newline="1">two</s>'));
});
