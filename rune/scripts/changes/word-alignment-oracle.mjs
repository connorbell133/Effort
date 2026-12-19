// Record synthetic source-byte ranges with the renderer's installed word diff.
// node rune/scripts/changes/word-alignment-oracle.mjs /path/to/packages/ui OUTPUT.json
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [renderer, output] = process.argv.slice(2);
assert.ok(renderer && output, 'expected renderer package path and output file');
const root = resolve(renderer, 'node_modules/@pierre/diffs');
const version = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')).version;
assert.equal(version, '1.7.3');
const { computeLineDiffRanges } = await import(pathToFileURL(resolve(root, 'dist/utils/computeLineDiffRanges.js')).href);
const byteRange = (source, [start, end]) => [Buffer.byteLength(source.slice(0, start)), Buffer.byteLength(source.slice(0, end))];

const alphabet = ['a', 'b', 'c'];
const words = alphabet.flatMap(a => alphabet.flatMap(b => alphabet.map(c => [a, b, c].join(' '))));
const pairs = words.flatMap(old => words.map(next => [old, next]));
pairs.push(
  ['', ''], ['', 'a a'], ['a a', ''],
  ['a a b', 'b b a'], ['b b a', 'a a b'],
  ['a b', 'b a'], ['a a a b', 'a b a a'],
  ['a b a b a', 'b a b a b'], ['a a', 'a a a a'],
  ['x(a, a, b)', 'x(b, b, a)'], ['a::a::b', 'b::b::a'],
  ['a\tb\ta', 'b\ta\tb'], ['a  a b', 'b b  a'],
  ['🌙 🌙 ⭐', '⭐ ⭐ 🌙'], ['变量 变量 值', '值 值 变量'],
  ['é é b', 'b b é'], ['same same', 'same same'],
  ['head a a b tail', 'head b b a tail'],
  ['same a a', 'same a a b'], ['same a a b', 'same a a'],
);
const cases = pairs.map(([old, next]) => {
  const { deletion, addition } = computeLineDiffRanges(old, next, 'word', 1000);
  return [old, next, deletion.map(range => byteRange(old, range)), addition.map(range => byteRange(next, range))];
});
// One case per line keeps the source/ranges inspectable and the matrix compact.
await writeFile(output, '[\n' + cases.map(row => '  ' + JSON.stringify(row)).join(',\n') + '\n]\n');
console.log('Recorded ' + cases.length + ' exact word-alignment cases from Pierre ' + version + '.');
