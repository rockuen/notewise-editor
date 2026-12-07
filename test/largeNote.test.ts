import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chooseNoteEditor,
  DEFAULT_LARGE_NOTE_THRESHOLD_KB,
  formatNoteSize,
  isLargeNote,
  largeNoteThresholdBytes,
  type NoteEditorChoice,
} from '../src/largeNote';

test('the threshold is in KiB, 0 turns the check off, junk falls back to 200', () => {
  assert.equal(DEFAULT_LARGE_NOTE_THRESHOLD_KB, 200);
  assert.equal(largeNoteThresholdBytes(200), 204800);
  assert.equal(largeNoteThresholdBytes(0.5), 512);
  assert.equal(largeNoteThresholdBytes(0), undefined);
  for (const junk of [undefined, null, '300', -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(largeNoteThresholdBytes(junk), 204800, String(junk));
  }
});

test('a note is large only when strictly over the threshold', () => {
  assert.equal(isLargeNote(204800, 200), false);
  assert.equal(isLargeNote(204801, 200), true);
  assert.equal(isLargeNote(10 * 1024 * 1024, 0), false);
  assert.equal(isLargeNote(1025, 1), true);
});

function asker(answer: NoteEditorChoice | undefined) {
  const calls: number[] = [];
  return {
    calls,
    ask: async () => {
      calls.push(1);
      return answer;
    },
  };
}

test('small notes open in NoteWise without asking', async () => {
  const a = asker('text');
  assert.equal(await chooseNoteEditor({ sizeBytes: 1300, thresholdKB: 200, alreadyOpenInNoteWise: false, ask: a.ask }), 'notewise');
  assert.equal(a.calls.length, 0);
});

test('turning the check off never asks, whatever the size', async () => {
  const a = asker('text');
  assert.equal(await chooseNoteEditor({ sizeBytes: 4_000_000, thresholdKB: 0, alreadyOpenInNoteWise: false, ask: a.ask }), 'notewise');
  assert.equal(a.calls.length, 0);
});

test('a large note asks once and follows the answer', async () => {
  for (const answer of ['text', 'notewise'] as const) {
    const a = asker(answer);
    assert.equal(await chooseNoteEditor({ sizeBytes: 358400, thresholdKB: 200, alreadyOpenInNoteWise: false, ask: a.ask }), answer);
    assert.equal(a.calls.length, 1);
  }
});

test('dismissing the question opens the text editor', async () => {
  const a = asker(undefined);
  assert.equal(await chooseNoteEditor({ sizeBytes: 358400, thresholdKB: 200, alreadyOpenInNoteWise: false, ask: a.ask }), 'text');
});

test('a question that cannot be shown falls back to the text editor instead of failing the tab', async () => {
  const ask = async (): Promise<NoteEditorChoice | undefined> => {
    throw new Error('DialogService: refused to show dialog in tests.');
  };
  assert.equal(await chooseNoteEditor({ sizeBytes: 358400, thresholdKB: 200, alreadyOpenInNoteWise: false, ask }), 'text');
});

test('a large note already open in NoteWise (split, second tab) does not ask again', async () => {
  const a = asker('text');
  assert.equal(await chooseNoteEditor({ sizeBytes: 358400, thresholdKB: 200, alreadyOpenInNoteWise: true, ask: a.ask }), 'notewise');
  assert.equal(a.calls.length, 0);
});

test('sizes read like the setting', () => {
  assert.equal(formatNoteSize(358400), '350 KB');
  assert.equal(formatNoteSize(204800), '200 KB');
  assert.equal(formatNoteSize(3.8 * 1024 * 1024), '3.8 MB');
});
