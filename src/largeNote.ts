/**
 * Large notes can freeze NoteWise for seconds to over a minute (lute parsing,
 * code-block layout) and cost the webview hundreds of MB, so NoteWise asks
 * before opening one. No `vscode` import: the decision is unit-tested in Node.
 */

/** Default for `noteWise.editor.largeNoteThresholdKB`. */
export const DEFAULT_LARGE_NOTE_THRESHOLD_KB = 200;

export type NoteEditorChoice = 'notewise' | 'text';

/**
 * Size in bytes above which a note counts as large (1 KB = 1024 bytes), or
 * undefined when the question is turned off (`0`). Anything that is not a
 * non-negative number falls back to the default.
 */
export function largeNoteThresholdBytes(thresholdKB: unknown): number | undefined {
  const kb =
    typeof thresholdKB === 'number' && Number.isFinite(thresholdKB) && thresholdKB >= 0
      ? thresholdKB
      : DEFAULT_LARGE_NOTE_THRESHOLD_KB;
  return kb === 0 ? undefined : kb * 1024;
}

export function isLargeNote(sizeBytes: number, thresholdKB: unknown): boolean {
  const limit = largeNoteThresholdBytes(thresholdKB);
  return limit !== undefined && sizeBytes > limit;
}

export interface LargeNoteCheck {
  sizeBytes: number;
  thresholdKB: unknown;
  /** Another NoteWise tab already shows this note, so the user agreed there. */
  alreadyOpenInNoteWise: boolean;
  /** Shows the question; undefined when it was dismissed. */
  ask(): PromiseLike<NoteEditorChoice | undefined>;
}

/**
 * Small notes, and notes already open in NoteWise, go straight to NoteWise.
 * Dismissing the question, or a question that could not be shown at all (VS
 * Code refuses dialogs in some modes), picks the text editor: it opens at once
 * and cannot freeze, so the note is never left behind an empty or failed tab.
 */
export async function chooseNoteEditor(check: LargeNoteCheck): Promise<NoteEditorChoice> {
  if (check.alreadyOpenInNoteWise || !isLargeNote(check.sizeBytes, check.thresholdKB)) return 'notewise';
  try {
    return (await check.ask()) ?? 'text';
  } catch {
    return 'text';
  }
}

/** `350 KB`, `3.8 MB` — binary units, matching the threshold setting. */
export function formatNoteSize(bytes: number): string {
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** The question's text; a note just over the limit never reads as equal to it. */
export function largeNoteQuestion(sizeBytes: number, thresholdKB: unknown): string {
  const limit = formatNoteSize(largeNoteThresholdBytes(thresholdKB) ?? 0);
  const size = formatNoteSize(sizeBytes);
  const sizeText = size === limit ? `just over ${limit}` : size;
  return `This note is ${sizeText}. NoteWise can freeze for a while opening notes over ${limit}.`;
}
