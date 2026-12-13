// Fixes applied to vditor's prebuilt bundle (node_modules/vditor/dist/index.js)
// while tsup bundles the webview. They make notes with many code blocks open in
// seconds instead of tens of seconds.
//
// Each `find` must occur exactly once in the bundle: a vditor upgrade that
// changes this code fails the build rather than silently dropping a fix. When
// that happens, check whether the upgrade fixed it upstream before porting.
import { readFile } from 'node:fs/promises';

export const VDITOR_PATCHES = [
  {
    // codeRender read each block's text with `innerText`, which forces a full
    // layout of the editor. Init renders the blocks one by one, inserting the
    // copy button between reads, so a note with 350 blocks laid out the whole
    // document 350 times (17-21 s in VSCodium). The IR preview `<code>` holds
    // plain text (or highlight.js spans) under `white-space: pre`, so its
    // `textContent` is the same text without the layout.
    name: 'codeRender reads code text without forcing layout',
    find: '        var codeText = e.innerText;\n',
    replace: '        var codeText = e.textContent;\n',
  },
  {
    // highlightRender runs once per code block during init, before highlight.js
    // has loaded, and addScript appended a fresh <script> for every call that
    // came before the first load finished: 350 blocks executed highlight.js
    // (1 MB) and its extra languages 350 times each (about 5 s after the note
    // showed). Calls for a script that is still loading now share its promise.
    name: 'addScript loads a script once while it is in flight',
    find: 'var addScript = function (path, id) {\n    return new Promise(function (resolve, reject) {\n',
    replace:
      'var addScriptPending = {};\n' +
      'var addScript = function (path, id) {\n' +
      '    var pendingKey = id + "\\n" + path;\n' +
      '    if (!document.getElementById(id) && addScriptPending[pendingKey]) {\n' +
      '        return addScriptPending[pendingKey];\n' +
      '    }\n' +
      '    var promise = addScriptOnce(path, id);\n' +
      '    if (!document.getElementById(id)) {\n' +
      '        addScriptPending[pendingKey] = promise;\n' +
      '        var clearPending = function () { delete addScriptPending[pendingKey]; };\n' +
      '        promise.then(clearPending, clearPending);\n' +
      '    }\n' +
      '    return promise;\n' +
      '};\n' +
      'var addScriptOnce = function (path, id) {\n' +
      '    return new Promise(function (resolve, reject) {\n',
  },
  {
    // Once highlight.js loaded, highlightRender rewrote every code block of the
    // note in one go. With Chromium accessibility on (Windows turns it on for
    // UI Automation clients), that one huge change made VSCodium's main process
    // stall for 1.5-2 minutes now and then, the whole window frozen. IR code
    // blocks are now highlighted when they come within 1000px of the editor's
    // visible area, so opening touches only the blocks on screen and
    // scrolling highlights the rest a few at a time. The block being edited
    // (expanded) is highlighted at once, as before, so it never shows plain.
    name: 'highlightRender highlights IR code blocks as they come into view',
    find:
      '            element.querySelectorAll("pre > code").forEach(function (block) {\n' +
      '                // ir & wysiwyg 区域不渲染\n',
    replace:
      '            element.querySelectorAll("pre > code").forEach(function (codeBlock) { highlightWhenVisible(codeBlock, function (block) {\n' +
      '                // ir & wysiwyg 区域不渲染\n',
  },
  {
    name: 'highlightRender highlights IR code blocks as they come into view (end)',
    find:
      '                block.insertAdjacentHTML("beforeend", lineNumberHTML);\n' +
      '            });\n' +
      '        });\n' +
      '    });\n' +
      '};\n',
    replace:
      '                block.insertAdjacentHTML("beforeend", lineNumberHTML);\n' +
      '            }); });\n' +
      '        });\n' +
      '    });\n' +
      '};\n' +
      'var highlightObservers = new WeakMap();\n' +
      'var highlightPending = new WeakMap();\n' +
      'var highlightWhenVisible = function (block, highlight) {\n' +
      '    var scroller = typeof IntersectionObserver === "function" && block.closest ? block.closest(".vditor-ir .vditor-reset") : null;\n' +
      '    var watch = scroller ? highlightObservers.get(scroller) : undefined;\n' +
      '    if (!scroller || block.closest(".vditor-ir__node--expand")) {\n' +
      '        if (watch && watch.targets.has(block)) {\n' +
      '            watch.forget(block);\n' +
      '        }\n' +
      '        highlight(block);\n' +
      '        return;\n' +
      '    }\n' +
      '    if (!watch) {\n' +
      '        var targets = new Set();\n' +
      '        var forget = function (target) {\n' +
      '            watch.observer.unobserve(target);\n' +
      '            targets.delete(target);\n' +
      '            highlightPending.delete(target);\n' +
      '        };\n' +
      '        watch = {\n' +
      '            targets: targets,\n' +
      '            sweep: 0,\n' +
      '            forget: forget,\n' +
      '            observer: new IntersectionObserver(function (entries) {\n' +
      '                entries.forEach(function (entry) {\n' +
      '                    var target = entry.target;\n' +
      '                    if (!target.isConnected) {\n' +
      '                        forget(target);\n' +
      '                        return;\n' +
      '                    }\n' +
      '                    if (!entry.isIntersecting) {\n' +
      '                        return;\n' +
      '                    }\n' +
      '                    var run = highlightPending.get(target);\n' +
      '                    forget(target);\n' +
      '                    if (run) {\n' +
      '                        run(target);\n' +
      '                    }\n' +
      '                });\n' +
      '            }, { root: scroller, rootMargin: "1000px 0px" }),\n' +
      '        };\n' +
      '        highlightObservers.set(scroller, watch);\n' +
      '    }\n' +
      '    highlightPending.set(block, highlight);\n' +
      '    watch.targets.add(block);\n' +
      '    watch.observer.observe(block);\n' +
      // A re-render (setValue, undo, a sync from the host) replaces blocks
      // that may never have come into view; let go of them once it is done.
      '    if (!watch.sweep) {\n' +
      '        watch.sweep = setTimeout(function () {\n' +
      '            watch.sweep = 0;\n' +
      '            watch.targets.forEach(function (target) {\n' +
      '                if (!target.isConnected) {\n' +
      '                    watch.forget(target);\n' +
      '                }\n' +
      '            });\n' +
      '        }, 0);\n' +
      '    }\n' +
      '};\n',
  },
];

/** Applies every patch to vditor's dist/index.js source; throws if one does not match exactly once. */
export function applyVditorPatches(source) {
  let out = source.replace(/\r\n/g, '\n');
  for (const patch of VDITOR_PATCHES) {
    const count = out.split(patch.find).length - 1;
    if (count !== 1) {
      throw new Error(`vditor patch "${patch.name}": expected its code once in vditor/dist/index.js, found ${count}.`);
    }
    out = out.replace(patch.find, () => patch.replace);
  }
  return out;
}

/** esbuild plugin that serves the patched vditor bundle. */
export function vditorPatchPlugin() {
  return {
    name: 'notewise-vditor-patches',
    setup(build) {
      build.onLoad({ filter: /[\\/]vditor[\\/]dist[\\/]index\.js$/ }, async (args) => ({
        contents: applyVditorPatches(await readFile(args.path, 'utf8')),
        loader: 'js',
      }));
    },
  };
}
