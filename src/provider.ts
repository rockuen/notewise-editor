import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { getHtmlOpenTarget, isHtmlPath, openInDefaultBrowser } from './browser';
import { defaultUiFontFamily } from './fonts';
import { chooseNoteEditor, DEFAULT_LARGE_NOTE_THRESHOLD_KB, largeNoteQuestion, type NoteEditorChoice } from './largeNote';
import type { ClientMessage, ColorRole, DocumentInfo, EditorPalette, EditorSettings, HostMessage, StageColors, StageIndentation, ThemeMode, SyntaxVisibility, WikiLinkCandidate } from './messages';

export const VIEW_TYPE = 'notewise.editor';

const DEFAULT_HEADING_COLORS = ['#ff7af2', '#ffcc3d', '#22d3ee', '#8bd450', '#c4b5fd', '#f5a524'];
const DEFAULT_LIST_COLORS = ['#9b968f', '#9b968f', '#9b968f', '#9b968f', '#9b968f', '#9b968f'];
const DEFAULT_QUOTE_COLORS = ['#8f949e', '#8f949e', '#8f949e', '#8f949e', '#8f949e', '#8f949e'];

const BLACK_HEADING_COLORS = ['#ff7af2', '#ffcc3d', '#22d3ee', '#8bd450', '#c4b5fd', '#f5a524'];
const BLACK_LIST_COLORS = ['#9b968f', '#9b968f', '#9b968f', '#9b968f', '#9b968f', '#9b968f'];
const BLACK_QUOTE_COLORS = ['#8f949e', '#8f949e', '#8f949e', '#8f949e', '#8f949e', '#8f949e'];
const WHITE_HEADING_COLORS = ['#b0009f', '#9b6500', '#007d91', '#4f7d00', '#6d55b8', '#995f00'];
const WHITE_LIST_COLORS = ['#4a4540', '#4a4540', '#4a4540', '#4a4540', '#4a4540', '#4a4540'];
const WHITE_QUOTE_COLORS = ['#4d5560', '#4d5560', '#4d5560', '#4d5560', '#4d5560', '#4d5560'];

const OPEN_IN_TEXT_EDITOR = 'Open in Text Editor';
const OPEN_ANYWAY = 'Open Anyway';

export class MarkdownStageLiveProvider implements vscode.CustomTextEditorProvider {
  /** Live NoteWise panels and the document URI each one shows. */
  private readonly panels = new Map<vscode.WebviewPanel, string>();
  /** One large-note question per URI, shared by editors opening it at the same time. */
  private readonly pendingChoices = new Map<string, Promise<NoteEditorChoice>>();
  /**
   * New URIs of notes renamed while open in NoteWise. VS Code closes the old
   * panel and resolves a new one for the new path; that one should not ask.
   */
  private readonly renamedOpenNotes = new Set<string>();
  private readonly updateTimers = new Map<vscode.WebviewPanel, ReturnType<typeof setTimeout>>();
  private editTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingEdit: string | undefined;
  private pendingEditDocument: vscode.TextDocument | undefined;
  private applyingEdit = false;
  private editQueue: Promise<void> = Promise.resolve();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          !event.affectsConfiguration('editor') &&
          !event.affectsConfiguration('noteWise.editor') &&
          !event.affectsConfiguration('breadcrumbs')
        )
          return;
        this.broadcastSettings();
      }),
      vscode.window.onDidChangeActiveColorTheme(() => {
        this.broadcastSettings();
      }),
      vscode.workspace.onWillRenameFiles((event) => {
        for (const { oldUri, newUri } of event.files) {
          const from = oldUri.toString();
          for (const uri of this.panels.values()) {
            // The file itself, or a note inside a renamed folder.
            if (uri !== from && !uri.startsWith(`${from}/`)) continue;
            // Kept until that editor resolves, which for a background tab is
            // only when it is next shown.
            this.renamedOpenNotes.add(newUri.toString() + uri.slice(from.length));
          }
        }
      })
    );
  }

  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    token: vscode.CancellationToken
  ): Promise<void> {
    let disposed = false;
    const disposeWatch = webviewPanel.onDidDispose(() => {
      disposed = true;
    });
    try {
      const choice = await this.chooseEditor(document);
      // Closed while the question was open: nothing left to fill.
      if (disposed || token.isCancellationRequested) return;
      if (choice === 'text' && (await this.reopenInTextEditor(document, webviewPanel))) return;
      if (disposed) return;
    } finally {
      disposeWatch.dispose();
    }
    this.panels.set(webviewPanel, document.uri.toString());
    this.notifyCalendarActiveFile(document, webviewPanel);

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
        ...(vscode.workspace.workspaceFolders?.map((folder) => folder.uri) ?? []),
      ],
    };
    webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

    const documentSub = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() !== document.uri.toString()) return;
      if (this.applyingEdit) return;
      // Save/revert also fire this with no content changes (dirty-flag flips);
      // echoing those would only race the webview's pending local edits.
      if (event.contentChanges.length === 0) return;

      const existingTimer = this.updateTimers.get(webviewPanel);
      if (existingTimer) clearTimeout(existingTimer);

      this.updateTimers.set(
        webviewPanel,
        setTimeout(() => {
          this.post(webviewPanel, { type: 'update', content: document.getText() });
        }, 80)
      );
    });

    const messageSub = webviewPanel.webview.onDidReceiveMessage((message: ClientMessage) => {
      switch (message.type) {
        case 'ready':
          void this.initializePanel(document, webviewPanel);
          break;
        case 'edit':
          this.applyFullDocumentEdit(document, message.content);
          break;
        case 'focus':
        case 'blur':
          break;
        case 'selectFont':
          vscode.commands.executeCommand('noteWise.editor.selectFont');
          break;
        case 'pasteImage':
          this.savePastedImage(document, webviewPanel, message);
          break;
        case 'save':
          void this.saveDocument(document, message.content).catch((error) => {
            vscode.window.showErrorMessage(`NoteWise save failed: ${String(error)}`);
          });
          break;
        case 'reload':
          void this.reloadFromDisk(document, webviewPanel)
            .catch((error) => {
              vscode.window.showErrorMessage(`NoteWise reload failed: ${String(error)}`);
            })
            // The webview holds its edits back until this arrives.
            .finally(() => this.post(webviewPanel, { type: 'reloadDone' }));
          break;
        case 'info':
          vscode.window.showInformationMessage(message.content);
          break;
        case 'error':
          vscode.window.showErrorMessage(message.content);
          break;
        case 'openLink':
          void this.openLink(document, message.href).catch((error) => {
            vscode.window.showErrorMessage(`NoteWise link open failed: ${String(error)}`);
          });
          break;
        case 'openWikiLink':
          void this.openWikiLink(document, message.target).catch((error) => {
            vscode.window.showErrorMessage(`NoteWise wiki link open failed: ${String(error)}`);
          });
          break;
        case 'updateSetting':
          this.updateSetting(message.key, message.value);
          break;
        case 'updateColor':
          this.updateColor(message.role, message.value, message.index);
          break;
        case 'resetColors':
          this.resetColors();
          break;
      }
    });

    const viewStateSub = webviewPanel.onDidChangeViewState(() => {
      if (webviewPanel.active) {
        this.notifyCalendarActiveFile(document, webviewPanel);
      }
    });

    webviewPanel.onDidDispose(() => {
      documentSub.dispose();
      messageSub.dispose();
      viewStateSub.dispose();
      this.panels.delete(webviewPanel);
      const timer = this.updateTimers.get(webviewPanel);
      if (timer) clearTimeout(timer);
      this.updateTimers.delete(webviewPanel);
    });
  }

  /** Asks first when the note is over `noteWise.editor.largeNoteThresholdKB`. */
  private chooseEditor(document: vscode.TextDocument): Promise<NoteEditorChoice> {
    const sizeBytes = Buffer.byteLength(document.getText(), 'utf8');
    const thresholdKB = vscode.workspace
      .getConfiguration('noteWise.editor')
      .get<number>('largeNoteThresholdKB', DEFAULT_LARGE_NOTE_THRESHOLD_KB);
    const uri = document.uri.toString();
    const pending = this.pendingChoices.get(uri);
    if (pending) return pending;
    const choice = chooseNoteEditor({
      sizeBytes,
      thresholdKB,
      alreadyOpenInNoteWise: [...this.panels.values()].includes(uri) || this.renamedOpenNotes.delete(uri),
      ask: async () => {
        let picked: string | undefined;
        try {
          picked = await vscode.window.showWarningMessage(
            largeNoteQuestion(sizeBytes, thresholdKB),
            {
              modal: true,
              detail: 'Change the limit with the noteWise.editor.largeNoteThresholdKB setting (0 turns this question off).',
            },
            OPEN_IN_TEXT_EDITOR,
            OPEN_ANYWAY
          );
        } catch {
          // VS Code refuses dialogs in some modes (e.g. extension tests).
          void vscode.window.showInformationMessage(
            `${largeNoteQuestion(sizeBytes, thresholdKB)} It opened in the text editor because the question could not be shown.`
          );
          return 'text';
        }
        if (picked === OPEN_ANYWAY) return 'notewise';
        if (picked === OPEN_IN_TEXT_EDITOR) return 'text';
        return undefined;
      },
    });
    this.pendingChoices.set(uri, choice);
    void choice.finally(() => this.pendingChoices.delete(uri));
    return choice;
  }

  /**
   * The webview never gets content. `default` names VS Code's text editor
   * explicitly, so a `workbench.editorAssociations` entry sending Markdown to
   * NoteWise cannot route it back here. False when the text editor failed to
   * open: NoteWise then opens the note itself rather than leave nothing.
   */
  private async reopenInTextEditor(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel): Promise<boolean> {
    try {
      await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default', {
        viewColumn: webviewPanel.viewColumn ?? vscode.ViewColumn.Active,
        preview: false,
      });
    } catch (error) {
      vscode.window.showErrorMessage(`NoteWise could not open the text editor, so it opens the note itself: ${String(error)}`);
      return false;
    }
    webviewPanel.dispose();
    return true;
  }

  private notifyCalendarActiveFile(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel) {
    if (!webviewPanel.active) return;
    if (document.uri.scheme !== 'file') return;
    vscode.commands.executeCommand('noteWise.calendar.setActiveFile', document.uri.fsPath);
  }

  private async initializePanel(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel) {
    this.notifyCalendarActiveFile(document, webviewPanel);
    this.post(webviewPanel, {
      type: 'init',
      content: document.getText(),
      settings: this.getEditorSettings(),
      document: await this.getDocumentInfo(document, webviewPanel.webview),
    });
  }

  private applyFullDocumentEdit(document: vscode.TextDocument, content: string) {
    if (content === document.getText()) return;
    this.pendingEdit = content;
    this.pendingEditDocument = document;

    if (this.editTimer) clearTimeout(this.editTimer);
    this.editTimer = setTimeout(async () => {
      const nextContent = this.pendingEdit;
      this.pendingEdit = undefined;
      this.pendingEditDocument = undefined;
      if (nextContent === undefined) return;
      await this.replaceDocumentText(document, nextContent);
    }, 80);
  }

  /**
   * Queued one at a time: each replacement measures the full range only after
   * the previous one landed (a stale range would leave the old tail behind), and
   * `applyingEdit` stays true for exactly the edit in flight.
   */
  private replaceDocumentText(document: vscode.TextDocument, content: string): Promise<void> {
    const run = async () => {
      if (content === document.getText()) return;
      const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, fullRange, content);

      this.applyingEdit = true;
      try {
        await vscode.workspace.applyEdit(edit);
      } finally {
        this.applyingEdit = false;
      }
    };
    const next = this.editQueue.then(run);
    this.editQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Applies the webview's current text right away, then saves. Going through
   * the 80ms debounce let save() write the text from before the latest typing.
   */
  private async saveDocument(document: vscode.TextDocument, content: string) {
    if (this.pendingEditDocument === document) {
      if (this.editTimer) clearTimeout(this.editTimer);
      this.editTimer = undefined;
      this.pendingEdit = undefined;
      this.pendingEditDocument = undefined;
    }
    await this.replaceDocumentText(document, content);
    // save() reports failure by resolving false, not by throwing.
    if (!(await document.save())) {
      vscode.window.showErrorMessage(`NoteWise could not save "${path.basename(document.uri.fsPath)}".`);
    }
  }

  /**
   * Re-reads the file from disk so edits made outside VS Code show up. VS Code
   * only auto-reloads a clean document, and never one with unsaved changes, so
   * this is the manual path. The webview flushes pending typing before asking,
   * so an edit still pending or in flight counts as unsaved too.
   */
  private async reloadFromDisk(document: vscode.TextDocument, panel: vscode.WebviewPanel) {
    if (document.uri.scheme !== 'file') {
      vscode.window.showInformationMessage('NoteWise can only reload notes saved on disk.');
      return;
    }
    const name = path.basename(document.uri.fsPath);
    try {
      await vscode.workspace.fs.stat(document.uri);
    } catch {
      // revert would swallow FILE_NOT_FOUND and mark the unsaved text clean.
      vscode.window.showErrorMessage(`NoteWise: "${name}" no longer exists on disk.`);
      return;
    }

    if (document.isDirty || this.pendingEditDocument === document || this.applyingEdit) {
      const choice = await vscode.window.showWarningMessage(
        `Discard unsaved changes to "${name}" and reload it from disk?`,
        { modal: true },
        'Reload'
      );
      if (choice !== 'Reload') return;
    }

    // A queued webview edit landing after the revert would restore the old text.
    if (this.pendingEditDocument === document) {
      if (this.editTimer) clearTimeout(this.editTimer);
      this.editTimer = undefined;
      this.pendingEdit = undefined;
      this.pendingEditDocument = undefined;
    }

    // `revert` re-reads the file and clears the dirty flag, but it acts on the
    // active editor — only run it while that is this panel, or it would
    // discard another file's unsaved changes.
    if (!panel.active) {
      vscode.window.showInformationMessage('NoteWise: click into the note, then reload again.');
      return;
    }
    await vscode.commands.executeCommand('workbench.action.files.revert');

    // The revert's change event queued an `update` of its own; the one below
    // replaces it (a second re-render would reset the caret again).
    const timer = this.updateTimers.get(panel);
    if (timer) clearTimeout(timer);
    this.updateTimers.delete(panel);

    this.post(panel, { type: 'update', content: document.getText() });
    if (document.isDirty) {
      vscode.window.showWarningMessage(`NoteWise could not reload "${name}" from disk.`);
    } else {
      vscode.window.setStatusBarMessage('NoteWise: reloaded from disk', 2500);
    }
  }

  private broadcastSettings() {
    const settings = this.getEditorSettings();
    for (const panel of this.panels.keys()) {
      this.post(panel, { type: 'settings', settings });
    }
  }

  private post(panel: vscode.WebviewPanel, message: HostMessage) {
    panel.webview.postMessage(message);
  }

  private async updateSetting(key: string, value: string | number | boolean) {
    if (key === 'breadcrumbs.enabled') {
      await vscode.workspace
        .getConfiguration('breadcrumbs')
        .update('enabled', Boolean(value), vscode.ConfigurationTarget.Global);
      this.broadcastSettings();
      return;
    }

    const allowedKeys = new Set([
      'theme.mode',
      'livePreview.syntaxVisibility',
      'ui.contentScale',
      'ui.typographyScale',
      'indentation.headingStep',
      'indentation.listStep',
      'indentation.blockquoteStep',
    ]);
    if (!allowedKeys.has(key)) return;

    const config = vscode.workspace.getConfiguration('noteWise.editor');
    await config.update(key, value, vscode.ConfigurationTarget.Global);
    this.broadcastSettings();
  }

  private async updateColor(role: ColorRole, value: string, index?: number) {
    const color = normalizeHexColor(value);
    if (!color) return;

    const mode = this.getThemeMode();
    const config = vscode.workspace.getConfiguration('noteWise.editor');

    if (role === 'foreground' || role === 'mutedForeground') {
      await config.update(`theme.${mode}.${role}`, color, vscode.ConfigurationTarget.Global);
      this.broadcastSettings();
      return;
    }

    if (typeof index !== 'number' || index < 0 || index > 5) return;
    const arrayKey = role === 'heading' ? 'headings' : role === 'list' ? 'lists' : 'blockquotes';

    // Start from the currently effective colors so a single edit only changes one stage.
    const current = this.getStageColors()[arrayKey];
    const next = [...current];
    while (next.length < 6) next.push(next[next.length - 1] ?? color);
    next[index] = color;

    await config.update(`theme.${mode}.${arrayKey}`, next, vscode.ConfigurationTarget.Global);
    // Keep the legacy override in sync when the user has configured it, otherwise it would mask theme colors.
    if (hasConfiguredValue(config.inspect(`stageColors.${arrayKey}`))) {
      await config.update(`stageColors.${arrayKey}`, next, vscode.ConfigurationTarget.Global);
    }
    this.broadcastSettings();
  }

  private async resetColors() {
    const mode = this.getThemeMode();
    const config = vscode.workspace.getConfiguration('noteWise.editor');
    const keys = [
      `theme.${mode}.foreground`,
      `theme.${mode}.mutedForeground`,
      `theme.${mode}.headings`,
      `theme.${mode}.lists`,
      `theme.${mode}.blockquotes`,
      'stageColors.headings',
      'stageColors.lists',
      'stageColors.blockquotes',
    ];
    for (const key of keys) {
      await config.update(key, undefined, vscode.ConfigurationTarget.Global);
    }
    this.broadcastSettings();
  }

  private getEditorSettings(): EditorSettings {
    const editor = vscode.workspace.getConfiguration('editor');
    const config = vscode.workspace.getConfiguration('noteWise.editor');
    const fontSize = clampNumber(editor.get<number>('fontSize', 14), 8, 48, 14);
    const rawLineHeight = editor.get<number>('lineHeight', 0);

    let lineHeight = 1.6;
    if (rawLineHeight > 0 && rawLineHeight < 4) {
      lineHeight = rawLineHeight;
    } else if (rawLineHeight >= 4) {
      lineHeight = rawLineHeight / Math.max(fontSize, 12);
    }

    return {
      fontFamily: this.getFontFamily(),
      fontSize,
      lineHeight: clampNumber(lineHeight, 1.2, 2.4, 1.6),
      tabSize: clampNumber(editor.get<number>('tabSize', 4), 1, 8, 4),
      contentScale: clampNumber(config.get<number>('ui.contentScale', 0.88), 0.7, 2, 0.88),
      typographyScale: clampNumber(config.get<number>('ui.typographyScale', 1), 0.85, 2.7, 1),
      syntaxVisibility: normalizeSyntaxVisibility(config.get<SyntaxVisibility>('livePreview.syntaxVisibility', 'auto')),
      themeMode: normalizeThemeMode(config.get<ThemeMode>('theme.mode', 'auto')),
      breadcrumbsEnabled: vscode.workspace.getConfiguration('breadcrumbs').get<boolean>('enabled', true),
      customCss: config.get<string>('customCss', ''),
      stageColors: this.getStageColors(),
      palette: this.getPalette(),
      indentation: {
        headingStep: clampNumber(config.get<number>('indentation.headingStep', 12), 0, 80, 12),
        listStep: clampNumber(config.get<number>('indentation.listStep', 18), 0, 80, 18),
        blockquoteStep: clampNumber(config.get<number>('indentation.blockquoteStep', 14), 0, 80, 14),
      } satisfies StageIndentation,
    };
  }

  private async getDocumentInfo(document: vscode.TextDocument, webview: vscode.Webview): Promise<DocumentInfo> {
    const fsPath = document.uri.fsPath;
    const name = path.basename(fsPath).replace(/\.(md|markdown)$/i, '');
    const folder = path.basename(path.dirname(fsPath));
    const resourceBaseUri = document.uri.scheme === 'file'
      ? `${webview.asWebviewUri(vscode.Uri.file(path.dirname(fsPath))).toString()}/`
      : null;
    const vditorCdnUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'vditor')).toString();
    const wikiLinks = await this.getWikiLinkCandidates(document);
    return { folder: folder || null, name, resourceBaseUri, vditorCdnUri, wikiLinks };
  }

  private async getWikiLinkCandidates(document: vscode.TextDocument): Promise<WikiLinkCandidate[]> {
    const files = await this.findMarkdownFiles();
    const currentPath = document.uri.scheme === 'file' ? normalizeFsPath(document.uri.fsPath) : '';
    const rawItems = files
      .filter((uri) => normalizeFsPath(uri.fsPath) !== currentPath)
      .map((uri) => {
        const label = stripMarkdownExtension(path.basename(uri.fsPath));
        const detail = this.getWorkspaceRelativeMarkdownTarget(uri);
        return { uri, label, detail };
      });

    const labelCounts = new Map<string, number>();
    for (const item of rawItems) {
      const key = item.label.toLocaleLowerCase();
      labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
    }

    return rawItems
      .map((item) => ({
        label: item.label,
        target: (labelCounts.get(item.label.toLocaleLowerCase()) ?? 0) > 1 ? item.detail : item.label,
        detail: item.detail,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ko'));
  }

  private getWorkspaceRelativeMarkdownTarget(uri: vscode.Uri): string {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    const relativePath = folder ? path.relative(folder.uri.fsPath, uri.fsPath) : path.basename(uri.fsPath);
    return toMarkdownPath(stripMarkdownExtension(relativePath));
  }

  private async findMarkdownFiles(): Promise<vscode.Uri[]> {
    if (!vscode.workspace.workspaceFolders?.length) return [];
    return vscode.workspace.findFiles('**/*.{md,markdown}', '**/{node_modules,.git,.obsidian}/**', 10000);
  }

  private async savePastedImage(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: Extract<ClientMessage, { type: 'pasteImage' }>
  ) {
    if (document.uri.scheme !== 'file') return;

    const match = /^data:([^;]+);base64,(.+)$/.exec(message.dataUrl);
    if (!match) return;

    const configuredFolder = vscode.workspace
      .getConfiguration('noteWise.editor')
      .get<string>('imageSaveFolder', 'assets')
      .trim() || 'assets';
    const documentDir = path.dirname(document.uri.fsPath);
    const targetDir = configuredFolder.includes('${projectRoot}')
      ? configuredFolder.replace('${projectRoot}', vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? documentDir)
      : path.resolve(documentDir, configuredFolder);
    await fs.mkdir(targetDir, { recursive: true });

    const extension = imageExtension(message.mimeType || match[1]);
    const stem = sanitizeFileName(path.parse(message.name ?? '').name) || 'image';
    const fileName = `${stem}-${timestampForFile()}.${extension}`;
    const targetPath = path.join(targetDir, fileName);
    await fs.writeFile(targetPath, Buffer.from(match[2], 'base64'));

    const relativePath = toMarkdownPath(path.relative(documentDir, targetPath));
    const alt = stem === 'image' ? 'image' : stem;
    this.post(panel, { type: 'insertText', text: `![${alt}](${relativePath})` });
  }

  private async openLink(document: vscode.TextDocument, href: string) {
    const target = resolveMarkdownLinkUri(document, href);
    if (!target) return;

    if (isExternalLinkUri(target)) {
      const opened = await vscode.env.openExternal(target);
      if (!opened) throw new Error(`External link could not be opened: ${target.toString(true)}`);
      return;
    }

    if (target.scheme === 'file' && isMarkdownPath(target.fsPath)) {
      await this.openMarkdownDocument(target);
      return;
    }

    if (target.scheme === 'file' && isHtmlPath(target.fsPath) && getHtmlOpenTarget() === 'browser') {
      await openInDefaultBrowser(withLinkSuffix(target, href));
      return;
    }

    await vscode.commands.executeCommand('vscode.open', target);
  }

  private async openWikiLink(document: vscode.TextDocument, rawTarget: string) {
    const target = parseWikiLinkTarget(rawTarget);
    if (!target) return;

    const existing = await this.resolveWikiLinkTarget(document, target);
    if (existing) {
      await this.openMarkdownDocument(existing);
      return;
    }

    const action = await vscode.window.showWarningMessage(`NoteWise document not found: ${target}`, 'Create');
    if (action !== 'Create') return;

    const uri = this.getNewWikiLinkUri(document, target);
    await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
    if (!(await fileExists(uri.fsPath))) {
      await fs.writeFile(uri.fsPath, `# ${path.basename(stripMarkdownExtension(uri.fsPath))}\n`, 'utf8');
    }
    await this.openMarkdownDocument(uri);
  }

  private async resolveWikiLinkTarget(document: vscode.TextDocument, target: string): Promise<vscode.Uri | undefined> {
    const normalized = normalizeWikiPath(target);
    const candidates = markdownPathCandidates(normalized);
    const documentDir = document.uri.scheme === 'file' ? path.dirname(document.uri.fsPath) : undefined;
    const workspaceFolders = vscode.workspace.workspaceFolders ?? [];

    if (isPathLikeWikiTarget(normalized)) {
      const roots = [
        ...(documentDir ? [documentDir] : []),
        ...workspaceFolders.map((folder) => folder.uri.fsPath),
      ];
      for (const root of roots) {
        for (const candidate of candidates) {
          const fsPath = path.resolve(root, candidate);
          if (await fileExists(fsPath)) return vscode.Uri.file(fsPath);
        }
      }
      return undefined;
    }

    const files = await this.findMarkdownFiles();
    const targetLower = normalized.toLocaleLowerCase();
    const matches = files.filter((uri) => stripMarkdownExtension(path.basename(uri.fsPath)).toLocaleLowerCase() === targetLower);
    if (matches.length === 0) return undefined;

    const sameDir = documentDir
      ? matches.find((uri) => normalizeFsPath(path.dirname(uri.fsPath)) === normalizeFsPath(documentDir))
      : undefined;
    if (sameDir) return sameDir;

    const exactCase = matches.find((uri) => stripMarkdownExtension(path.basename(uri.fsPath)) === normalized);
    return exactCase ?? matches[0];
  }

  private getNewWikiLinkUri(document: vscode.TextDocument, target: string): vscode.Uri {
    const normalized = normalizeWikiPath(target);
    const relativePath = hasMarkdownExtension(normalized) ? normalized : `${normalized}.md`;
    if (isPathLikeWikiTarget(normalized) && vscode.workspace.workspaceFolders?.length) {
      return vscode.Uri.file(path.resolve(vscode.workspace.workspaceFolders[0].uri.fsPath, relativePath));
    }
    const baseDir = document.uri.scheme === 'file'
      ? path.dirname(document.uri.fsPath)
      : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? this.context.extensionPath;
    return vscode.Uri.file(path.resolve(baseDir, relativePath));
  }

  private async openMarkdownDocument(uri: vscode.Uri) {
    await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE, {
      viewColumn: vscode.ViewColumn.Active,
      preview: false,
    });
  }

  private getFontFamily(): string {
    const configured = vscode.workspace.getConfiguration('noteWise.editor').get<string>('ui.fontFamily', '').trim();
    if (!configured) return defaultUiFontFamily();
    if (configured.includes(',') || configured.includes('"') || configured.includes("'")) return configured;
    return `"${configured}", ${defaultUiFontFamily()}`;
  }

  private getThemeMode(): Exclude<ThemeMode, 'auto'> {
    const configured = vscode.workspace.getConfiguration('noteWise.editor').get<ThemeMode>('theme.mode', 'auto');
    if (configured === 'black' || configured === 'white') return configured;

    const kind = vscode.window.activeColorTheme.kind;
    if (kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight) return 'white';
    return 'black';
  }

  private getStageColors(): StageColors {
    const config = vscode.workspace.getConfiguration('noteWise.editor');
    const mode = this.getThemeMode();
    const defaultHeadings = mode === 'black' ? BLACK_HEADING_COLORS : WHITE_HEADING_COLORS;
    const defaultLists = mode === 'black' ? BLACK_LIST_COLORS : WHITE_LIST_COLORS;
    const defaultBlockquotes = mode === 'black' ? BLACK_QUOTE_COLORS : WHITE_QUOTE_COLORS;

    const headings = normalizeColorArray(config.get<string[]>(`theme.${mode}.headings`), defaultHeadings);
    const lists = normalizeColorArray(config.get<string[]>(`theme.${mode}.lists`), defaultLists);
    const blockquotes = normalizeColorArray(config.get<string[]>(`theme.${mode}.blockquotes`), defaultBlockquotes);

    return {
      headings: hasConfiguredValue(config.inspect('stageColors.headings'))
        ? normalizeColorArray(config.get<string[]>('stageColors.headings'), DEFAULT_HEADING_COLORS)
        : headings,
      lists: hasConfiguredValue(config.inspect('stageColors.lists'))
        ? normalizeColorArray(config.get<string[]>('stageColors.lists'), DEFAULT_LIST_COLORS)
        : lists,
      blockquotes: hasConfiguredValue(config.inspect('stageColors.blockquotes'))
        ? normalizeColorArray(config.get<string[]>('stageColors.blockquotes'), DEFAULT_QUOTE_COLORS)
        : blockquotes,
    };
  }

  private getPalette(): EditorPalette {
    const config = vscode.workspace.getConfiguration('noteWise.editor');
    const mode = this.getThemeMode();
    const isBlack = mode === 'black';
    const background = config.get<string>(`theme.${mode}.background`, isBlack ? '#1b1b1d' : '#ffffff');
    const foreground = config.get<string>(`theme.${mode}.foreground`, isBlack ? '#cccfd6' : '#1f2328');
    const mutedForeground = config.get<string>(`theme.${mode}.mutedForeground`, isBlack ? '#717784' : '#57606a');

    return {
      mode,
      background,
      foreground,
      mutedForeground,
      activeLine: isBlack ? '#222327' : '#f3f4f6',
      gutterBackground: background,
      gutterForeground: isBlack ? '#4b4f59' : '#9aa0a6',
      selectionBackground: isBlack ? '#34415e80' : '#b7d3f780',
      cursor: isBlack ? '#ff7a6d' : '#c0392b',
    };
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'main.global.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'main.css'));

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: http: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource}; font-src ${webview.cspSource};">
  <link rel="stylesheet" href="${styleUri}">
  <title>NoteWise Editor</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function parseWikiLinkTarget(rawTarget: string): string | undefined {
  const withoutAlias = rawTarget.split('|')[0]?.trim() ?? '';
  const fragmentIndex = withoutAlias.search(/[#^]/);
  const target = (fragmentIndex >= 0 ? withoutAlias.slice(0, fragmentIndex) : withoutAlias).trim();
  return target.length > 0 ? target : undefined;
}

function normalizeWikiPath(target: string): string {
  return target
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
    .trim();
}

function markdownPathCandidates(target: string): string[] {
  if (hasMarkdownExtension(target)) return [target];
  return [`${target}.md`, `${target}.markdown`];
}

function hasMarkdownExtension(value: string): boolean {
  return /\.(md|markdown)$/i.test(value);
}

function isMarkdownPath(value: string): boolean {
  return hasMarkdownExtension(value.split(/[?#]/, 1)[0] ?? value);
}

function resolveMarkdownLinkUri(document: vscode.TextDocument, href: string): vscode.Uri | undefined {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return undefined;
  if (trimmed.startsWith('//')) return vscode.Uri.parse(`https:${trimmed}`);
  if (hasUriScheme(trimmed)) return vscode.Uri.parse(trimmed);

  const pathPart = getLinkPathPart(trimmed);
  if (!pathPart) return undefined;

  const baseDir = document.uri.scheme === 'file'
    ? path.dirname(document.uri.fsPath)
    : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  return vscode.Uri.file(path.resolve(baseDir, safeDecodeUriComponent(pathPart)));
}

function isExternalLinkUri(uri: vscode.Uri): boolean {
  return ['http', 'https', 'mailto', 'tel'].includes(uri.scheme.toLocaleLowerCase());
}

function hasUriScheme(value: string): boolean {
  if (/^[a-zA-Z]:[\\/]/.test(value)) return false;
  return /^[a-z][a-z0-9+.-]*:/i.test(value);
}

function getLinkPathPart(value: string): string {
  const markerIndex = value.search(/[?#]/);
  return markerIndex >= 0 ? value.slice(0, markerIndex) : value;
}

/**
 * Re-attaches the `?query` / `#fragment` that `getLinkPathPart` stripped, so a
 * note link like `report.html#summary` still reaches the anchor in the browser.
 */
function withLinkSuffix(uri: vscode.Uri, href: string): vscode.Uri {
  const trimmed = href.trim();
  const markerIndex = trimmed.search(/[?#]/);
  if (markerIndex < 0) return uri;

  const suffix = trimmed.slice(markerIndex);
  if (suffix.startsWith('#')) return uri.with({ fragment: suffix.slice(1) });

  const hashIndex = suffix.indexOf('#');
  return hashIndex < 0
    ? uri.with({ query: suffix.slice(1) })
    : uri.with({ query: suffix.slice(1, hashIndex), fragment: suffix.slice(hashIndex + 1) });
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isPathLikeWikiTarget(value: string): boolean {
  return value.includes('/') || value.includes('\\');
}

function stripMarkdownExtension(value: string): string {
  return value.replace(/\.(md|markdown)$/i, '');
}

async function fileExists(fsPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(fsPath);
    return stat.isFile();
  } catch {
    return false;
  }
}

function normalizeFsPath(fsPath: string): string {
  return path.normalize(fsPath).toLocaleLowerCase();
}

function normalizeColorArray(value: readonly string[] | undefined, fallback: readonly string[]): string[] {
  const result = [...fallback];
  if (!Array.isArray(value)) return result;

  for (let index = 0; index < Math.min(6, value.length); index++) {
    const color = value[index];
    if (typeof color === 'string' && color.trim().length > 0) {
      result[index] = color.trim();
    }
  }
  return result;
}

function normalizeHexColor(value: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return undefined;
}

function normalizeSyntaxVisibility(value: string | undefined): SyntaxVisibility {
  return value === 'always' || value === 'never' ? value : 'auto';
}

function normalizeThemeMode(value: string | undefined): ThemeMode {
  return value === 'black' || value === 'white' ? value : 'auto';
}

interface ConfigurationInspection<T> {
  globalValue?: T;
  workspaceValue?: T;
  workspaceFolderValue?: T;
  globalLanguageValue?: T;
  workspaceLanguageValue?: T;
  workspaceFolderLanguageValue?: T;
}

function hasConfiguredValue<T>(inspection: ConfigurationInspection<T> | undefined): boolean {
  if (!inspection) return false;
  return (
    inspection.globalValue !== undefined ||
    inspection.workspaceValue !== undefined ||
    inspection.workspaceFolderValue !== undefined ||
    inspection.globalLanguageValue !== undefined ||
    inspection.workspaceLanguageValue !== undefined ||
    inspection.workspaceFolderLanguageValue !== undefined
  );
}

function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function getNonce(): string {
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

function imageExtension(mimeType: string): string {
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('gif')) return 'gif';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('svg')) return 'svg';
  return 'png';
}

function sanitizeFileName(value: string): string {
  return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

function timestampForFile(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function toMarkdownPath(value: string): string {
  return value.split(path.sep).join('/');
}
