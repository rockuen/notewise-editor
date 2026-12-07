import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as vscode from 'vscode';
import { recorded, resetRecorded } from './mocks/vscode';

// The real `vscode` here is test/mocks/vscode.ts (aliased by scripts/run-tests.mjs).
const { activateDateWise } = require('../src/datewise.js') as {
  activateDateWise(context: unknown): void;
};

function activate() {
  resetRecorded();
  const context = { subscriptions: [] as unknown[], extensionUri: vscode.Uri.file('/ext'), extensionPath: '/ext' };
  activateDateWise(context);
  return context;
}

test('startup does not open the calendar view, even long after activation', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    activate();
    mock.timers.tick(60_000);
    const opened = recorded.commands.filter((c) => c.id === 'noteWise.calendarView.focus' || c.id.startsWith('workbench.view.extension.notewise'));
    assert.deepEqual(opened, []);
  } finally {
    mock.timers.reset();
  }
});

test('the rest of startup stays: view provider, toggle command and status bar item', () => {
  activate();
  assert.deepEqual(recorded.registeredViews, ['noteWise.calendarView']);
  assert.ok(recorded.registeredCommands.has('noteWise.calendar.focusCalendar'));
  assert.equal(recorded.statusBarItems.length, 1);
  const [item] = recorded.statusBarItems;
  assert.equal(item.shown, true);
  assert.equal(item.command, 'noteWise.calendar.focusCalendar');
  assert.match(item.text, /NoteWise/);
});

test('the user can still open the calendar from the toggle command', () => {
  activate();
  recorded.registeredCommands.get('noteWise.calendar.focusCalendar')?.();
  assert.deepEqual(
    recorded.commands.map((c) => c.id),
    ['noteWise.calendarView.focus']
  );
});

test('renaming from the calendar goes through a WorkspaceEdit, so NoteWise hears about it', async () => {
  activate();
  recorded.inputBoxAnswer = 'renamed.md';
  const provider = recorded.viewProviders.get('noteWise.calendarView') as { _renameFile(path: string): Promise<void> };
  await provider._renameFile('/notes/old.md');
  assert.equal(recorded.fsRenames.length, 0, 'workspace.fs.rename fires no onWillRenameFiles');
  assert.equal(recorded.appliedEdits.length, 1);
  const [rename] = recorded.appliedEdits[0].renames;
  assert.equal(rename.from.fsPath, '/notes/old.md');
  assert.match(rename.to.fsPath, /renamed[.]md$/);
  assert.deepEqual(rename.options, { overwrite: false });
  assert.deepEqual(recorded.errors, []);
});
