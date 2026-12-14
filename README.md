# NoteWise Markdown Editor

No more Obsidian switching.

NoteWise Markdown Editor combines a calendar sidebar with a polished Markdown live editor for VS Code and VSCodium.

## Features

- Calendar sidebar with date-based note navigation from DateWise. It opens in the right-hand Secondary Side Bar by default (VS Code 1.106+); `Ctrl+Shift+B` / `Cmd+Shift+B` or the `NoteWise` status bar item toggles it. NoteWise does not open it at startup; VS Code brings it back if it was open when you last closed the window. Drag the NoteWise icon to move it elsewhere - VS Code remembers your layout.
- Optional Google Calendar schedule in the calendar sidebar (via gogcli). Set `noteWise.calendar.showSchedule` to `false` - or click the turn-off button in the login/token-expired box - to hide it and stop every gogcli call.
- Custom live editor for `.md` and `.markdown` files.
- Notes over 200 KB ask before opening in NoteWise, which can freeze for a while on very large notes, and offer the text editor instead. Change the limit with `noteWise.editor.largeNoteThresholdKB` (`0` turns the question off).
- Markdown preview behavior for tables, images, links, headings, lists, and blockquotes while staying editable.
- Spreadsheet-style table cell selection: drag from one cell into another (or Shift+click) to select a block of cells, then `Ctrl+C` / `Cmd+C` copies them as rows and columns that paste into a spreadsheet such as Excel as cells. A drag inside one cell still selects text.
- External `http`, `https`, `mailto`, and `tel` links open through the OS default browser/app.
- Local `.html` files open in the web browser instead of an editor tab - both note links and calendar clicks - keeping any `#anchor` from the link. Set `noteWise.openHtmlIn` to `editor` to go back to the old behavior.
- Inline code keeps the same font size as surrounding text for readability.
- Obsidian-style wiki links with `[[` note suggestions, clickable highlighted `[[Note]]` text, and missing-note creation.
- Pasted images are saved to an `assets` folder and inserted as Markdown image links.
- A Reload button next to Save re-reads the note from disk, so edits made in another app (e.g. Obsidian) show up. It asks first when there are unsaved changes.
- Explorer context menu, editor tab menu, and `Ctrl+Shift+Alt+M` / `Cmd+Shift+Alt+M` open shortcut.
- Custom CSS injection for editor layout and Markdown styling tweaks.
- Black and white editor palettes with automatic VS Code theme detection.
- Editor font selection from installed system fonts.
- Markdown syntax visibility, typography, and indentation settings.
- NoteWise product icon and optional Markdown file icon theme.

## Commands

- `NoteWise: Open with NoteWise Markdown Editor`
- `NoteWise: Switch NoteWise Markdown Editor`
- `NoteWise: Select Editor Font`
- `NoteWise: Open in Browser`
- `NoteWise: Open in Editor`
- `NoteWise: Focus Calendar`
- `NoteWise: Install Google Calendar Connector`

The default editor switch keybinding is `Ctrl+K Y` or `Cmd+K Y`.
The default open keybinding is `Ctrl+Shift+Alt+M` or `Cmd+Shift+Alt+M`.
The default calendar focus keybinding is `Ctrl+Shift+B` or `Cmd+Shift+B`.

Inside the editor, `Alt+1` through `Alt+5` set the current line to a heading — `Alt+1` → H2, `Alt+2` → H3, `Alt+3` → H4, `Alt+4` → H5, `Alt+5` → H6. These are handled inside the editor and take priority over any conflicting VS Code keybinding.

## File Icon Theme

To use the NoteWise image for Markdown files, run `Preferences: File Icon Theme` and select `NoteWise Markdown File Icons`.

## Settings

NoteWise keeps the existing setting keys for compatibility:

```json
{
  "noteWise.openHtmlIn": "browser",
  "noteWise.calendar.openMarkdownIn": "editor",
  "noteWise.calendar.showSchedule": true,
  "noteWise.editor.theme.mode": "auto",
  "noteWise.editor.ui.fontFamily": "",
  "noteWise.editor.imageSaveFolder": "assets",
  "noteWise.editor.largeNoteThresholdKB": 200,
  "noteWise.editor.customCss": "",
  "noteWise.editor.indentation.listStep": 18,
  "noteWise.editor.indentation.blockquoteStep": 14,
  "noteWise.editor.livePreview.syntaxVisibility": "auto"
}
```

## Development

Active development/build work should happen outside the Obsidian vault:

```powershell
cd "C:\Users\FURSYS\OneDrive\Developed Apps\notewise-editor"
```

```powershell
npm install
npm run typecheck
npm test
npm run build
npm run package
```

## GitHub Automation

Repository: https://github.com/rockuen/notewise-editor

Pushes to `main` run the `Publish Open VSX` GitHub Actions workflow:

1. `npm ci`
2. `npm run typecheck`
3. `npm audit --omit=dev`
4. `npm run package`
5. Publish the generated VSIX to Open VSX with the `OVSX_PAT` repository secret

Duplicate versions are skipped, so pushing documentation-only changes does not fail the workflow.
Automation was verified with a successful documentation-only push run:
https://github.com/rockuen/notewise-editor/actions/runs/27730053424

## Publishing

Open VSX identity:

- Publisher: `rockuen`
- Extension ID: `rockuen.notewise-editor`
- Published version: `0.1.41`
- Current local package: `notewise-editor-0.1.41.vsix`
- Listing: https://open-vsx.org/extension/rockuen/notewise-editor

Publish with an Open VSX token stored in `OVSX_PAT`:

```powershell
$env:OVSX_PAT = "<token>"
npx ovsx verify-pat rockuen -p $env:OVSX_PAT
npx ovsx publish ".\notewise-editor-0.1.41.vsix" -p $env:OVSX_PAT
```

The token can also be stored with `npx ovsx login rockuen` or provided by a CI secret named `OVSX_PAT`.

Publish history:

- 2026-06-17: Published `rockuen.notewise-editor` v0.1.20 to Open VSX.
- Verified after publish with `npx ovsx get rockuen.notewise-editor --metadata`.
- The one-time token used for the publish was not written to project files. Rotate/revoke that token after use if it was shared in chat.
- 2026-06-18: Prepared v0.1.21 to open external web/app hyperlinks via `vscode.env.openExternal` while keeping Markdown file links inside NoteWise.
- 2026-06-18: Published v0.1.22 to Open VSX and connected GitHub push-to-main automation through GitHub Actions.
- 2026-06-18: Verified documentation-only pushes succeed by skipping the already-published v0.1.22 version.
- 2026-06-18: Prepared v0.1.23 to show calendar Properties only for the active Markdown editor tab.
- 2026-06-20: Prepared v0.1.24 so Korean IME Tab/Shift+Tab key events follow the same NoteWise indentation path as English input.
- 2026-06-20: Prepared v0.1.25 so Tab/Shift+Tab inside list and checklist items always runs NoteWise indent/outdent instead of focus traversal.
- 2026-06-21: Prepared v0.1.26 to pin the calendar Properties panel to the bottom of the sidebar.
- 2026-06-21: Published v0.1.26 to Open VSX manually from the local machine after GitHub-hosted publish attempts had returned 503.
- 2026-06-30: Published v0.1.41 to Open VSX. Fixed external link opening from the IR-mode editor: Vditor IR links render as `<span data-type="a">` (not `<a>`), so the old `closest('a')` handler never matched; now Vditor's `link.click` callback forwards every link (IR/WYSIWYG/preview) to the host `openExternal` path with a double-open guard. The expired `OVSX_PAT` secret was renewed before rerunning the publish workflow (the 503s in the log were noise; the real failure was `Invalid access token`).
