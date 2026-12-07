import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as vscode from 'vscode';
import { MarkdownStageLiveProvider } from '../src/provider';
import { recorded, resetRecorded } from './mocks/vscode';

// The real `vscode` here is test/mocks/vscode.ts (aliased by scripts/run-tests.mjs).

function fakeDocument(fsPath: string, sizeBytes: number) {
  const text = 'a'.repeat(sizeBytes);
  return { uri: vscode.Uri.file(fsPath), getText: () => text } as unknown as import('vscode').TextDocument;
}

function fakePanel() {
  const state = { html: undefined as string | undefined, htmlSets: 0, disposed: 0 };
  const noop = () => ({ dispose() {} });
  const disposeListeners = new Set<() => void>();
  const panel = {
    active: false,
    viewColumn: 2,
    webview: {
      options: {},
      cspSource: 'vscode-resource:',
      get html() {
        return state.html ?? '';
      },
      set html(value: string) {
        state.html = value;
        state.htmlSets++;
      },
      asWebviewUri: (uri: { toString(): string }) => uri,
      onDidReceiveMessage: noop,
      postMessage: async () => true,
    },
    onDidChangeViewState: noop,
    onDidDispose(listener: () => void) {
      disposeListeners.add(listener);
      return { dispose: () => disposeListeners.delete(listener) };
    },
    dispose() {
      state.disposed++;
      for (const listener of [...disposeListeners]) listener();
    },
  };
  return { panel: panel as unknown as import('vscode').WebviewPanel, state };
}

function makeProvider() {
  const context = { subscriptions: [], extensionUri: vscode.Uri.file('/ext'), extensionPath: '/ext' };
  return new MarkdownStageLiveProvider(context as unknown as import('vscode').ExtensionContext);
}

const token = { isCancellationRequested: false } as import('vscode').CancellationToken;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const openWithCalls = () => recorded.commands.filter((c) => c.id === 'vscode.openWith');

beforeEach(() => resetRecorded());

test('a small note opens in NoteWise without a question', async () => {
  const { panel, state } = fakePanel();
  await makeProvider().resolveCustomTextEditor(fakeDocument('/notes/small.md', 1300), panel, token);
  assert.equal(recorded.warnings.length, 0);
  assert.equal(state.htmlSets, 1);
  assert.equal(state.disposed, 0);
});

test('a note over 200 KB asks, as a modal, with both choices', async () => {
  recorded.warningAnswer = 'Open Anyway';
  const { panel } = fakePanel();
  await makeProvider().resolveCustomTextEditor(fakeDocument('/notes/big.md', 210 * 1024), panel, token);
  assert.equal(recorded.warnings.length, 1);
  const [warning] = recorded.warnings;
  assert.deepEqual(warning.items, ['Open in Text Editor', 'Open Anyway']);
  assert.equal((warning.options as { modal?: boolean }).modal, true);
  assert.match(warning.message, /210 KB/);
  assert.match(warning.message, /200 KB/);
});

test('"Open Anyway" builds the NoteWise webview as usual', async () => {
  recorded.warningAnswer = 'Open Anyway';
  const { panel, state } = fakePanel();
  await makeProvider().resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), panel, token);
  assert.equal(state.htmlSets, 1);
  assert.equal(state.disposed, 0);
  assert.equal(openWithCalls().length, 0);
});

test('"Open in Text Editor" opens the default text editor in that column and drops the webview unbuilt', async () => {
  recorded.warningAnswer = 'Open in Text Editor';
  const { panel, state } = fakePanel();
  const document = fakeDocument('/notes/big.md', 300 * 1024);
  await makeProvider().resolveCustomTextEditor(document, panel, token);
  assert.equal(state.htmlSets, 0, 'no webview content');
  assert.equal(state.disposed, 1);
  const calls = openWithCalls();
  assert.equal(calls.length, 1);
  // 'default' is VS Code's own text editor: an editorAssociations entry
  // mapping *.md to NoteWise cannot send it back here.
  assert.equal(calls[0].args[0], document.uri);
  assert.equal(calls[0].args[1], 'default');
  assert.equal((calls[0].args[2] as { viewColumn?: number }).viewColumn, 2);
});

test('dismissing the question behaves like "Open in Text Editor"', async () => {
  recorded.warningAnswer = undefined;
  const { panel, state } = fakePanel();
  await makeProvider().resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), panel, token);
  assert.equal(state.htmlSets, 0);
  assert.equal(state.disposed, 1);
  assert.equal(openWithCalls()[0]?.args[1], 'default');
});

test('the threshold comes from noteWise.editor.largeNoteThresholdKB; 0 never asks', async () => {
  const provider = makeProvider();
  recorded.config.set('noteWise.editor.largeNoteThresholdKB', 0);
  await provider.resolveCustomTextEditor(fakeDocument('/notes/huge.md', 4 * 1024 * 1024), fakePanel().panel, token);
  assert.equal(recorded.warnings.length, 0);

  recorded.config.set('noteWise.editor.largeNoteThresholdKB', 1);
  recorded.warningAnswer = 'Open Anyway';
  await provider.resolveCustomTextEditor(fakeDocument('/notes/two-kb.md', 2048), fakePanel().panel, token);
  assert.equal(recorded.warnings.length, 1);
});

test('a second NoteWise tab on a note the user already opened anyway does not ask again', async () => {
  const provider = makeProvider();
  recorded.warningAnswer = 'Open Anyway';
  await provider.resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), fakePanel().panel, token);
  assert.equal(recorded.warnings.length, 1);
  const second = fakePanel();
  await provider.resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), second.panel, token);
  assert.equal(recorded.warnings.length, 1);
  assert.equal(second.state.htmlSets, 1);
});

test('a note just over the limit does not read as the same size as the limit', async () => {
  recorded.warningAnswer = 'Open Anyway';
  await makeProvider().resolveCustomTextEditor(fakeDocument('/notes/edge.md', 204801), fakePanel().panel, token);
  assert.equal(recorded.warnings[0].message, 'This note is just over 200 KB. NoteWise can freeze for a while opening notes over 200 KB.');
});

test('the same note opened twice at once asks once and both editors follow the answer', async () => {
  const answer = deferred<string | undefined>();
  recorded.warningAnswer = answer.promise;
  const provider = makeProvider();
  const first = fakePanel();
  const second = fakePanel();
  const opening = [
    provider.resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), first.panel, token),
    provider.resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), second.panel, token),
  ];
  answer.resolve('Open Anyway');
  await Promise.all(opening);
  assert.equal(recorded.warnings.length, 1);
  assert.equal(first.state.htmlSets, 1);
  assert.equal(second.state.htmlSets, 1);
});

test('renaming a note open in NoteWise does not ask again for the new path', async () => {
  const provider = makeProvider();
  recorded.warningAnswer = 'Open Anyway';
  const old = fakePanel();
  await provider.resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), old.panel, token);
  assert.equal(recorded.warnings.length, 1);
  // VS Code: will-rename event, old panel closed, new panel resolved.
  for (const listener of recorded.renameListeners) {
    listener({ files: [{ oldUri: vscode.Uri.file('/notes/big.md'), newUri: vscode.Uri.file('/notes/renamed.md') }] });
  }
  old.panel.dispose();
  const renamed = fakePanel();
  await provider.resolveCustomTextEditor(fakeDocument('/notes/renamed.md', 300 * 1024), renamed.panel, token);
  assert.equal(recorded.warnings.length, 1);
  assert.equal(renamed.state.htmlSets, 1);
});

test('renaming the folder of an open large note carries over too', async () => {
  const provider = makeProvider();
  recorded.warningAnswer = 'Open Anyway';
  const old = fakePanel();
  await provider.resolveCustomTextEditor(fakeDocument('/notes/sub/big.md', 300 * 1024), old.panel, token);
  for (const listener of recorded.renameListeners) {
    listener({ files: [{ oldUri: vscode.Uri.file('/notes/sub'), newUri: vscode.Uri.file('/notes/moved') }] });
  }
  old.panel.dispose();
  await provider.resolveCustomTextEditor(fakeDocument('/notes/moved/big.md', 300 * 1024), fakePanel().panel, token);
  assert.equal(recorded.warnings.length, 1);
});

test('closing the tab while the question is open leaves nothing behind', async () => {
  const provider = makeProvider();
  const answer = deferred<string | undefined>();
  recorded.warningAnswer = answer.promise;
  const closed = fakePanel();
  const opening = provider.resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), closed.panel, token);
  closed.panel.dispose();
  answer.resolve('Open Anyway');
  await opening;
  assert.equal(closed.state.htmlSets, 0);
  // Not counted as open, so the next open asks again.
  recorded.warningAnswer = 'Open Anyway';
  await provider.resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), fakePanel().panel, token);
  assert.equal(recorded.warnings.length, 2);
});

test('if the text editor cannot open, NoteWise opens the note instead of leaving nothing', async () => {
  recorded.warningAnswer = 'Open in Text Editor';
  recorded.failOpenWith = true;
  const { panel, state } = fakePanel();
  await makeProvider().resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), panel, token);
  assert.equal(recorded.errors.length, 1);
  assert.equal(state.disposed, 0);
  assert.equal(state.htmlSets, 1);
});

test('when VS Code refuses to show the question, the note opens in the text editor and says why', async () => {
  recorded.warningAnswer = Promise.reject(new Error('DialogService: refused to show dialog in tests.'));
  (recorded.warningAnswer as Promise<unknown>).catch(() => {});
  const { panel, state } = fakePanel();
  await makeProvider().resolveCustomTextEditor(fakeDocument('/notes/big.md', 300 * 1024), panel, token);
  assert.equal(state.htmlSets, 0);
  assert.equal(state.disposed, 1);
  assert.equal(openWithCalls()[0]?.args[1], 'default');
  assert.equal(recorded.infos.length, 1);
  assert.match(recorded.infos[0], /could not be shown/);
});
