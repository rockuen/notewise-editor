/**
 * Excel-style cell range selection in the editor's markdown tables.
 *
 * Dragging from one cell into another selects the rectangle of cells between
 * them (Shift+click extends from the caret's cell or the current anchor), and
 * Ctrl/Cmd+C copies it as tab-separated text plus an HTML table, so it pastes
 * into a spreadsheet as cells. A drag that stays inside one cell is the
 * browser's own text selection, as before.
 *
 * Nothing in the editable DOM changes: vditor turns the editable DOM back into
 * markdown, and a class or attribute on a cell could end up in the saved note.
 * The highlight is a <style> element in <head> whose rules address the selected
 * cells by their :nth-child path, so it follows layout on its own and vanishes
 * with the rule. Any edit, key press or click elsewhere drops the selection
 * before the path can point at the wrong cells.
 */

export interface CellPos {
  row: number;
  col: number;
}

export interface CellRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** The rectangle spanned by two cells, in either order. */
export function cellRect(a: CellPos, b: CellPos): CellRect {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

/** One spreadsheet field: quoted when it holds a tab, line break or quote. */
function tsvField(text: string): string {
  return /[\t\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows of cell texts as tab-separated lines, the way Excel copies cells. */
export function cellsToTsv(rows: string[][]): string {
  return rows.map((row) => row.map(tsvField).join('\t')).join('\r\n') + '\r\n';
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Rows of cell texts as an HTML table; `headerRows` leading rows use <th>. */
export function cellsToHtml(rows: string[][], headerRows = 0): string {
  const body = rows
    .map((row, index) => {
      const tag = index < headerRows ? 'th' : 'td';
      const cells = row.map((text) => `<${tag}>${escapeHtml(text).replace(/\r?\n/g, '<br>')}</${tag}>`).join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<table>${body}</table>`;
}

const ZWSP = String.fromCharCode(0x200b);

/**
 * The text a cell shows. vditor's IR mode keeps the markdown around inline
 * nodes in marker spans (`**`, `[`, `](url)`) that only show while the caret
 * is in them; they are dropped so a copy does not depend on where the caret
 * was. Inline math and HTML copy as their source (`x^2`). <br> becomes a line break; vditor's zero-width spaces go.
 */
export function cellText(cell: Element): string {
  const clone = cell.cloneNode(true) as Element;
  // A `<br>` typed into a markdown cell is inline HTML, kept as its source.
  clone.querySelectorAll('[data-type="html-inline"]').forEach((html) => {
    if (/^<br\s*\/?>$/i.test((html.textContent ?? '').split(ZWSP).join('').trim())) html.replaceWith('\n');
  });
  // Inline math and HTML keep their source and a rendered preview side by side;
  // the source is what reads sensibly as text.
  clone.querySelectorAll('.vditor-ir__preview, .vditor-wysiwyg__preview').forEach((preview) => preview.remove());
  clone.querySelectorAll('.vditor-ir__marker:not(.vditor-ir__marker--pre)').forEach((marker) => marker.remove());
  clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return (clone.textContent ?? '').split(ZWSP).join('').replace(/[ \t]*\n[ \t]*/g, '\n').trim();
}

/** Table rows in document order (thead, then tbody). */
function tableRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.rows);
}

function posOf(cell: HTMLTableCellElement): CellPos | undefined {
  const row = cell.parentElement as HTMLTableRowElement | null;
  const table = row?.closest('table');
  if (!row || !table) return undefined;
  const rowIndex = tableRows(table).indexOf(row);
  return rowIndex < 0 ? undefined : { row: rowIndex, col: cell.cellIndex };
}

/** `:nth-child` path from `ancestor` (exclusive) down to `node`. */
function childPath(ancestor: Element, node: Element): string | undefined {
  const parts: string[] = [];
  let current: Element | null = node;
  while (current && current !== ancestor) {
    const parent: Element | null = current.parentElement;
    if (!parent) return undefined;
    parts.unshift(`> :nth-child(${Array.prototype.indexOf.call(parent.children, current) + 1})`);
    current = parent;
  }
  return current === ancestor ? parts.join(' ') : undefined;
}

/** The editable content element a table sits in, with a selector that finds it. */
function editableOf(table: Element): { element: Element; selector: string } | undefined {
  const element = table.closest('.vditor-reset');
  const mode = element?.parentElement;
  if (!element || !mode) return undefined;
  if (mode.classList.contains('vditor-ir')) return { element, selector: '.vditor-ir > .vditor-reset' };
  if (mode.classList.contains('vditor-wysiwyg')) return { element, selector: '.vditor-wysiwyg > .vditor-reset' };
  return undefined;
}

/** A cell of a markdown table that can be edited (not an HTML block preview). */
function editableCell(target: EventTarget | null, root: HTMLElement): HTMLTableCellElement | undefined {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const cell = element?.closest<HTMLTableCellElement>('td, th');
  if (!cell || !root.contains(cell)) return undefined;
  if (cell.closest('.vditor-ir__preview, .vditor-wysiwyg__preview, .vditor-preview')) return undefined;
  const table = cell.closest('table');
  if (!table || !editableOf(table)) return undefined;
  return cell;
}

function cellAt(table: HTMLTableElement, pos: CellPos): HTMLTableCellElement | undefined {
  return tableRows(table)[pos.row]?.cells[pos.col];
}

/** A collapsed range at a point inside `cell`, or at the start of the cell. */
function caretAt(x: number, y: number, cell: Element): Range {
  const range = document.caretRangeFromPoint?.(x, y);
  if (range && cell.contains(range.startContainer)) {
    range.collapse(true);
    return range;
  }
  const start = document.createRange();
  start.selectNodeContents(cell);
  start.collapse(true);
  return start;
}

const STYLE_ID = 'msl-table-cell-selection';

export function attachTableCellSelection(root: HTMLElement): () => void {
  let table: HTMLTableElement | undefined;
  let anchor: CellPos | undefined;
  let focus: CellPos | undefined;
  /** The range the caret had at mousedown, put back while cells are selected. */
  let caret: Range | undefined;
  /** Set between a mousedown in a cell and the mouseup. */
  let dragging = false;
  let style: HTMLStyleElement | undefined;
  /** Watches the note while cells are selected, to follow or drop them. */
  let observer: MutationObserver | undefined;

  /**
   * Cells are selected and still on screen. vditor rebuilds the note without
   * any event here (toolbar undo, reload, the host's setValue) and hides one
   * mode's DOM when switching to the other; a selection left behind would
   * paint and copy cells that are gone.
   */
  const active = (): boolean => {
    if (!table || !anchor || !focus) return false;
    if (table.isConnected && table.getClientRects().length > 0) return true;
    clear();
    return false;
  };

  const paint = () => {
    if (!table || !anchor || !focus || !table.isConnected) {
      style?.remove();
      style = undefined;
      observer?.disconnect();
      observer = undefined;
      return;
    }
    const editable = editableOf(table);
    const tablePath = editable && childPath(editable.element, table);
    if (!editable || tablePath === undefined) {
      clear();
      return;
    }
    const tableSelector = `${editable.selector} ${tablePath}`;
    const rect = cellRect(anchor, focus);
    const rows = tableRows(table);
    const selectors: string[] = [];
    for (let r = rect.top; r <= rect.bottom; r += 1) {
      const row = rows[r];
      if (!row) continue;
      const rowPath = childPath(table, row);
      if (rowPath === undefined) continue;
      for (let c = rect.left; c <= rect.right && c < row.cells.length; c += 1) {
        selectors.push(`${tableSelector} ${rowPath} > :nth-child(${c + 1})`);
      }
    }
    if (!observer) {
      // A rebuilt note leaves the table detached (active() then clears); a
      // change elsewhere may move it, so the paths are worked out again.
      // vditor also touches the caret's cell on some keys (Ctrl+C included),
      // which must not drop the cells about to be copied.
      observer = new MutationObserver(() => {
        if (active()) paint();
      });
      observer.observe(editable.element, { childList: true, subtree: true, characterData: true });
    }
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    // While cells are selected the caret and any stray text selection in the
    // table stay invisible: the cells are the selection.
    style.textContent = `${selectors.join(',\n')} {
  background: var(--msl-doc-selection, rgba(255,111,97,.25)) !important;
}
${tableSelector} ::selection { background: transparent !important; }
${editable.selector} { caret-color: transparent !important; }
`;
  };

  function clear() {
    table = undefined;
    anchor = undefined;
    focus = undefined;
    caret = undefined;
    style?.remove();
    style = undefined;
    observer?.disconnect();
    observer = undefined;
  }

  /** Keep the browser's own selection at the caret while cells are selected. */
  const restoreCaret = () => {
    const selection = window.getSelection();
    if (!selection) return;
    if (caret && root.contains(caret.startContainer)) {
      const current = selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
      if (current && current.collapsed && current.startContainer === caret.startContainer && current.startOffset === caret.startOffset) {
        return;
      }
      selection.removeAllRanges();
      selection.addRange(caret.cloneRange());
    } else if (!selection.isCollapsed) {
      selection.collapseToStart();
    }
  };

  const selectRect = (nextTable: HTMLTableElement, from: CellPos, to: CellPos) => {
    table = nextTable;
    anchor = from;
    focus = to;
    paint();
  };

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const cell = editableCell(event.target, root);
    const pos = cell && posOf(cell);
    const cellTable = cell?.closest('table') ?? undefined;

    if (event.shiftKey && cell && pos && cellTable && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Shift+click: extend from the selection's anchor, or from the caret's cell.
      let from = table === cellTable ? anchor : undefined;
      if (!from) {
        const selection = window.getSelection();
        const anchorNode = selection?.anchorNode;
        const caretCell = anchorNode ? editableCell(anchorNode, root) : undefined;
        if (selection && anchorNode && caretCell && caretCell !== cell && caretCell.closest('table') === cellTable) {
          from = posOf(caretCell);
          caret = document.createRange();
          caret.setStart(anchorNode, selection.anchorOffset);
        }
      }
      if (from) {
        event.preventDefault();
        selectRect(cellTable, from, pos);
        restoreCaret();
        dragging = true;
        return;
      }
    }

    clear();
    if (!cell || !pos || !cellTable || event.detail > 1) return;
    dragging = true;
    table = cellTable;
    anchor = pos;
    // Where the browser puts the caret for this click. Read now: once the drag
    // has crossed a border the selection's start may be in another cell.
    caret = caretAt(event.clientX, event.clientY, cell);
  };

  const onMouseMove = (event: MouseEvent) => {
    if (!dragging || !table || !anchor) return;
    if ((event.buttons & 1) === 0) {
      dragging = false;
      return;
    }
    const cell = editableCell(event.target, root);
    if (!cell || cell.closest('table') !== table) {
      const over = event.target instanceof Element ? event.target : null;
      const editable = editableOf(table)?.element;
      const elsewhere = !!over && !!editable && editable.contains(over) && !over.contains(table) && !table.contains(over);
      if (elsewhere) {
        // Onto another block of the note: an ordinary text selection from
        // where the drag began, as before cells were selectable.
        if (focus) {
          focus = undefined;
          paint();
        }
        return;
      }
      // Between cells, past the table's edge or outside the note: keep the cells.
      if (active()) restoreCaret();
      return;
    }
    const pos = posOf(cell);
    if (!pos) return;
    if (pos.row === anchor.row && pos.col === anchor.col) {
      // Back in the first cell: plain text selection again.
      if (focus) {
        focus = undefined;
        paint();
      }
      return;
    }
    if (!focus || focus.row !== pos.row || focus.col !== pos.col) {
      focus = pos;
      paint();
    }
    restoreCaret();
  };

  const onMouseUp = () => {
    if (!dragging) return;
    dragging = false;
    if (active()) restoreCaret();
    else if (!focus) {
      // A click or a drag inside one cell: nothing selected as cells.
      table = undefined;
      anchor = undefined;
      caret = undefined;
    }
  };

  /** The browser extends its selection on its own during a drag; undo that. */
  const onSelectionChange = () => {
    if (dragging && active()) restoreCaret();
  };

  const selectedRows = (): { rows: string[][]; headerRows: number } | undefined => {
    if (!table || !anchor || !focus || !table.isConnected) return undefined;
    const rect = cellRect(anchor, focus);
    const rows: string[][] = [];
    let headerRows = 0;
    for (let r = rect.top; r <= rect.bottom; r += 1) {
      const texts: string[] = [];
      let header = true;
      for (let c = rect.left; c <= rect.right; c += 1) {
        const cell = cellAt(table, { row: r, col: c });
        texts.push(cell ? cellText(cell) : '');
        if (cell?.tagName !== 'TH') header = false;
      }
      if (header && rows.length === headerRows) headerRows += 1;
      rows.push(texts);
    }
    return { rows, headerRows };
  };

  const onCopy = (event: ClipboardEvent) => {
    if (!active() || !event.clipboardData) return;
    const selected = selectedRows();
    if (!selected) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData.setData('text/plain', cellsToTsv(selected.rows));
    event.clipboardData.setData('text/html', cellsToHtml(selected.rows, selected.headerRows));
  };

  /** Copy is only enabled with a collapsed selection if beforecopy is cancelled. */
  const onBeforeCopy = (event: Event) => {
    if (active()) event.preventDefault();
  };

  /** Cut copies only: cells are not cleared (that is an edit, not supported yet). */
  const onCut = (event: ClipboardEvent) => {
    if (!active()) return;
    onCopy(event);
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!active()) return;
    if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && !event.altKey && (key === 'c' || key === 'x' || key === 'insert')) return;
    if (event.shiftKey && event.key === 'Delete') return; // Shift+Delete is cut.
    if (event.key === 'Backspace' || event.key === 'Delete' || event.key === 'Escape') {
      // The caret sits in the first cell; deleting a character there is not
      // what anyone means with cells selected. Clearing cells is not supported.
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    clear();
  };

  const onEdit = () => {
    if (active()) clear();
  };

  root.addEventListener('mousedown', onMouseDown, true);
  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('mouseup', onMouseUp, true);
  document.addEventListener('selectionchange', onSelectionChange);
  root.addEventListener('beforecopy', onBeforeCopy, true);
  root.addEventListener('copy', onCopy, true);
  root.addEventListener('beforecut', onBeforeCopy, true);
  root.addEventListener('cut', onCut, true);
  root.addEventListener('keydown', onKeyDown, true);
  root.addEventListener('beforeinput', onEdit, true);
  root.addEventListener('input', onEdit, true);
  root.addEventListener('compositionstart', onEdit, true);

  return () => {
    clear();
    dragging = false;
    root.removeEventListener('mousedown', onMouseDown, true);
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('mouseup', onMouseUp, true);
    document.removeEventListener('selectionchange', onSelectionChange);
    root.removeEventListener('beforecopy', onBeforeCopy, true);
    root.removeEventListener('copy', onCopy, true);
    root.removeEventListener('beforecut', onBeforeCopy, true);
    root.removeEventListener('cut', onCut, true);
    root.removeEventListener('keydown', onKeyDown, true);
    root.removeEventListener('beforeinput', onEdit, true);
    root.removeEventListener('input', onEdit, true);
    root.removeEventListener('compositionstart', onEdit, true);
  };
}
