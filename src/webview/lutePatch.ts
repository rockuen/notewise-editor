/**
 * Like Obsidian, only `~~text~~` strikes through. lute also treats a single
 * `~text~` as strikethrough, which mangles ranges such as `8~10°C (4~7)`, and
 * vditor has no option for it. vditor gets its lute instance from `Lute.New()`
 * (setLute) and renders the initial value with it right away, so wrapping that
 * factory switches the rule off before the first render: a note with `~` no
 * longer has to be rendered a second time after init.
 */

interface LuteInstance {
  SetGFMStrikethrough1?(enable: boolean): void;
}

interface LuteFactory {
  New(...args: unknown[]): LuteInstance | null | undefined;
}

type LuteHost = { Lute?: unknown };
type LoadEventTarget = Pick<Document, 'addEventListener' | 'removeEventListener'>;

const wrappedFactories = new WeakSet<object>();
const strikethrough1OffInstances = new WeakSet<object>();
const listeningDocuments = new WeakSet<object>();

/** Wraps `Lute.New` once; returns false while lute is not loaded yet. */
export function patchLuteFactory(lute: unknown): boolean {
  if (!isLuteFactory(lute)) return false;
  if (wrappedFactories.has(lute)) return true;

  const create = lute.New;
  lute.New = function (this: unknown, ...args: unknown[]) {
    const instance = create.apply(this, args);
    if (instance && typeof instance.SetGFMStrikethrough1 === 'function') {
      instance.SetGFMStrikethrough1(false);
      strikethrough1OffInstances.add(instance);
    }
    return instance;
  };
  wrappedFactories.add(lute);
  return true;
}

/** True when the instance came from the wrapped factory (single `~` already off). */
export function isStrikethrough1Off(instance: unknown): boolean {
  return typeof instance === 'object' && instance !== null && strikethrough1OffInstances.has(instance);
}

/**
 * vditor loads lute.min.js with its own `<script>` and calls `Lute.New()` from
 * that element's onload handler. A capturing `load` listener on the document
 * runs before the element's own handler, so the factory gets wrapped between
 * the script running and vditor using it.
 */
export function installLuteStrikethroughPatch(
  host: LuteHost = window as unknown as LuteHost,
  doc: LoadEventTarget = document
): void {
  if (patchLuteFactory(host.Lute)) return;
  if (listeningDocuments.has(doc)) return;
  listeningDocuments.add(doc);

  const onLoad = (event: Event) => {
    if ((event.target as { nodeName?: string } | null)?.nodeName !== 'SCRIPT') return;
    if (!patchLuteFactory(host.Lute)) return;
    doc.removeEventListener('load', onLoad, true);
    listeningDocuments.delete(doc);
  };
  doc.addEventListener('load', onLoad, true);
}

function isLuteFactory(value: unknown): value is LuteFactory {
  return typeof value === 'object' && value !== null && typeof (value as { New?: unknown }).New === 'function';
}
