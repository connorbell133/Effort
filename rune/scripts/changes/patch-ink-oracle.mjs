// Generate synthetic, source-byte reference data with the exact renderer's installed
// Pierre implementation and themes. No application, checkout content or browser is used.
// node rune/scripts/changes/patch-ink-oracle.mjs /path/to/packages/ui OUTPUT.json
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [renderer, output] = process.argv.slice(2);
assert.ok(renderer && output, 'expected renderer package path and output file');
const packageRoot = resolve(renderer, 'node_modules/@pierre/diffs');
const themeRoot = resolve(renderer, 'node_modules/@pierre/theme');
const version = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8')).version;
const themeVersion = JSON.parse(await readFile(resolve(themeRoot, 'package.json'), 'utf8')).version;
assert.equal(version, '1.7.3');
assert.equal(themeVersion, '2.1.0');
const fromPierre = path => import(pathToFileURL(resolve(packageRoot, 'dist', path)).href);
const { computeLineDiffRanges } = await fromPierre('utils/computeLineDiffRanges.js');
const { processFile } = await fromPierre('utils/parsePatchFiles.js');
const { renderDiffWithHighlighter } = await fromPierre('utils/renderDiffWithHighlighter.js');
const { getSharedHighlighter, disposeHighlighter } = await fromPierre('highlighter/shared_highlighter.js');
const byteRange = (source, [start, end]) => [Buffer.byteLength(source.slice(0, start)), Buffer.byteLength(source.slice(0, end))];
const wordCases = [
  ['two-separated-words', '\tlet count = 42; // blue', '\tlet count = 43; // green', true],
  ['unicode-emoji', 'let café = "🌙";', 'let café = "⭐";', true],
  ['single-word', 'a b c', 'a x c', true],
  ['indent', '\tlet x = 1;', '    let x = 1;', true],
  ['punctuation', 'a += b', 'a -= b', true],
  ['insert-word', 'foo baz', 'foo bar baz', false],
  ['delete-word', 'foo bar baz', 'foo baz', false],
  ['cjk-identifier', '变量 = 1', '变量值 = 1', true],
  ['combining-mark', 'let cafe\u0301 = 1', 'let café = 1', false],
  ['repeated-word', 'a b a', 'a a b', false],
  ['repeated-token-tie', 'a a b', 'b b a', false],
  ['repeated-punctuation', 'fn f(a, a)', 'fn f(b, a)', false],
  ['long-line-budget', 'x'.repeat(1001), 'y', true],
];
const words = wordCases.map(([id, old, next, mustMatch]) => {
  const ranges = computeLineDiffRanges(old, next, 'word', 1000);
  return { id, old, next, mustMatch, deletion: ranges.deletion.map(range => byteRange(old, range)), addition: ranges.addition.map(range => byteRange(next, range)) };
});

const syntaxCases = [
  ['rust', 'src/main.rs', '@@ -1,3 +1,3 @@\n fn main() {\n-\tlet count = 42; // blue\n+\tlet count = 43; // green\n }\n@@ -9 +9 @@\n-let café = "🌙";\n+let café = "⭐";\n'],
  ['typescript', 'src/view.ts', '@@ -1,2 +1,2 @@\n-export const label = "hello"; // old\n+export const label = "world"; // new\n console.log(label);\n'],
  ['python', 'src/sample.py', '@@ -1,2 +1,2 @@\n def greet(value):\n-    return f"🧪 {value}" # old\n+    return f"⭐ {value}" # new\n'],
  ['unsupported', 'src/note.unknown-fixture', '@@ -1 +1 @@\n-before plain 🌙\n+after plain ⭐\n'],
];
const syntax = [];
const highlighter = await getSharedHighlighter({ themes: ['pierre-light', 'pierre-dark'], langs: ['rust', 'typescript', 'python', 'text'] });
try {
  for (const [id, path, body] of syntaxCases) {
    const patch = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${body}`;
    const diff = processFile(patch, { isGitDiff: true, throwOnError: true });
    assert.equal(diff.isPartial, true);
    const rendered = renderDiffWithHighlighter(diff, highlighter, { theme: { light: 'pierre-light', dark: 'pierre-dark' }, useTokenTransformer: false, tokenizeMaxLineLength: 1000, lineDiffType: 'word', maxLineDiffLength: 1000 });
    const rows = [];
    for (const [side, originals, astRows] of [['old', diff.deletionLines, rendered.code.deletionLines], ['new', diff.additionLines, rendered.code.additionLines]]) {
      assert.equal(astRows.length, originals.length);
      for (const [index, row] of astRows.entries()) {
        const source = originals[index].replace(/\r?\n$/, '');
        let text = '';
        const spans = [];
        function walk(node, light, dark) {
          const style = node.properties?.style ?? '';
          light = /--diffs-token-light:(#[\da-f]{6})/i.exec(style)?.[1].toLowerCase() ?? light;
          dark = /--diffs-token-dark:(#[\da-f]{6})/i.exec(style)?.[1].toLowerCase() ?? dark;
          if (node.type === 'text') {
            const start = Buffer.byteLength(text);
            text += node.value;
            const end = Buffer.byteLength(text);
            if (light && dark && start < end) spans.push({ start, end, light, dark });
          } else for (const child of node.children ?? []) walk(child, light, dark);
        }
        walk(row, null, null);
        assert.equal(text, source, `${id} ${side} ${index}`);
        rows.push({ side, number: row.properties['data-line'], source, spans });
      }
    }
    syntax.push({ id, path, patch, rows });
  }
} finally {
  await disposeHighlighter();
}
await writeFile(output, JSON.stringify({ reference: `@pierre/diffs ${version} / @pierre/theme ${themeVersion}`, words, syntax }, null, 2) + '\n');
console.log(`Recorded ${words.length} word cases and ${syntax.length} syntax fixtures from Pierre.`);
