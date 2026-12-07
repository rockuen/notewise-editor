/**
 * The slice of the `vscode` API the tests reach, recording what the code under
 * test asks of VS Code. scripts/run-tests.mjs aliases `vscode` to this file.
 */

type Listener = (...args: unknown[]) => unknown;

export interface Recorded {
  commands: { id: string; args: unknown[] }[];
  registeredCommands: Map<string, Listener>;
  registeredViews: string[];
  warnings: { message: string; options: unknown; items: string[] }[];
  errors: string[];
  statusBarItems: { text: string; command?: string; shown: boolean }[];
  config: Map<string, unknown>;
  /** What the next showWarningMessage resolves to (a promise holds the answer back). */
  warningAnswer: string | undefined | Promise<string | undefined>;
  /** vscode.openWith rejects while this is set. */
  failOpenWith: boolean;
  renameListeners: Listener[];
  infos: string[];
  viewProviders: Map<string, unknown>;
  inputBoxAnswer: string | undefined;
  appliedEdits: WorkspaceEdit[];
  fsRenames: unknown[][];
}

export const recorded: Recorded = {
  commands: [],
  registeredCommands: new Map(),
  registeredViews: [],
  warnings: [],
  errors: [],
  statusBarItems: [],
  config: new Map(),
  warningAnswer: undefined,
  failOpenWith: false,
  renameListeners: [],
  infos: [],
  viewProviders: new Map(),
  inputBoxAnswer: undefined,
  appliedEdits: [],
  fsRenames: [],
};

export function resetRecorded() {
  recorded.commands.length = 0;
  recorded.registeredCommands.clear();
  recorded.registeredViews.length = 0;
  recorded.warnings.length = 0;
  recorded.errors.length = 0;
  recorded.statusBarItems.length = 0;
  recorded.config.clear();
  recorded.warningAnswer = undefined;
  recorded.failOpenWith = false;
  recorded.renameListeners.length = 0;
  recorded.infos.length = 0;
  recorded.viewProviders.clear();
  recorded.inputBoxAnswer = undefined;
  recorded.appliedEdits.length = 0;
  recorded.fsRenames.length = 0;
}

const disposable = () => ({ dispose() {} });
const event = () => (_listener: Listener) => disposable();

export class Uri {
  private constructor(readonly scheme: string, readonly fsPath: string) {}
  static file(fsPath: string) {
    return new Uri('file', fsPath);
  }
  static joinPath(base: Uri, ...segments: string[]) {
    return new Uri(base.scheme, [base.fsPath, ...segments].join('/'));
  }
  get path() {
    return this.fsPath.split(String.fromCharCode(92)).join('/');
  }
  toString() {
    return `${this.scheme}://${this.path}`;
  }
}

export class WorkspaceEdit {
  readonly renames: { from: Uri; to: Uri; options?: unknown }[] = [];
  renameFile(from: Uri, to: Uri, options?: unknown) {
    this.renames.push({ from, to, options });
  }
}

export class MarkdownString {
  value = '';
  isTrusted = false;
  supportThemeIcons = false;
  constructor(value?: string) {
    this.value = value ?? '';
  }
  appendMarkdown(text: string) {
    this.value += text;
    return this;
  }
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export enum ViewColumn {
  Active = -1,
  One = 1,
}

export enum ColorThemeKind {
  Light = 1,
  Dark = 2,
  HighContrast = 3,
  HighContrastLight = 4,
}

export enum ConfigurationTarget {
  Global = 1,
}

export const commands = {
  registerCommand(id: string, callback: Listener) {
    recorded.registeredCommands.set(id, callback);
    return disposable();
  },
  async executeCommand(id: string, ...args: unknown[]) {
    recorded.commands.push({ id, args });
    if (id === 'vscode.openWith' && recorded.failOpenWith) throw new Error('openWith failed');
    return undefined;
  },
};

export const window = {
  registerWebviewViewProvider(id: string, provider: unknown) {
    recorded.registeredViews.push(id);
    recorded.viewProviders.set(id, provider);
    return disposable();
  },
  createStatusBarItem() {
    const item = {
      text: '',
      tooltip: undefined as unknown,
      command: undefined as string | undefined,
      shown: false,
      show() {
        item.shown = true;
      },
      hide() {
        item.shown = false;
      },
      dispose() {},
    };
    recorded.statusBarItems.push(item);
    return item;
  },
  async showWarningMessage(message: string, options: unknown, ...items: string[]) {
    recorded.warnings.push({ message, options, items });
    return recorded.warningAnswer;
  },
  async showErrorMessage(message: string) {
    recorded.errors.push(message);
    return undefined;
  },
  async showInformationMessage(message: string) {
    recorded.infos.push(message);
    return undefined;
  },
  async showInputBox() {
    return recorded.inputBoxAnswer;
  },
  onDidChangeActiveColorTheme: event(),
  onDidChangeActiveTextEditor: event(),
  activeColorTheme: { kind: ColorThemeKind.Dark },
  activeTextEditor: undefined,
  tabGroups: { all: [], activeTabGroup: { activeTab: undefined } },
};

export const workspace = {
  workspaceFolders: undefined as { uri: Uri }[] | undefined,
  getConfiguration(section?: string) {
    return {
      get<T>(key: string, fallback?: T): T | undefined {
        const full = section ? `${section}.${key}` : key;
        return recorded.config.has(full) ? (recorded.config.get(full) as T) : fallback;
      },
      async update() {},
    };
  },
  onDidChangeConfiguration: event(),
  onDidChangeTextDocument: event(),
  onWillRenameFiles(listener: Listener) {
    recorded.renameListeners.push(listener);
    return disposable();
  },
  async findFiles() {
    return [];
  },
  async applyEdit(edit: WorkspaceEdit) {
    recorded.appliedEdits.push(edit);
    return true;
  },
  fs: {
    async stat() {
      throw new Error('ENOENT');
    },
    async rename(...args: unknown[]) {
      recorded.fsRenames.push(args);
    },
  },
};

export const env = {
  async openExternal() {
    return true;
  },
};
