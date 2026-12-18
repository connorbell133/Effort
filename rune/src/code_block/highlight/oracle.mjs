// Offline syntax-only oracle: use the renderer's real Shiki helper and installed locked packages.
// No code from the fixtures is evaluated. Record full UTF-8 spans, rather than only color samples.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dependencies] = process.argv.slice(2);
assert.ok(dependencies, "Pass the read-only packages/ui directory with locked dependencies installed.");
const requireRenderer = createRequire(resolve(dependencies, "package.json"));
const source = new URL("../../../../packages/ui/src/lib/highlight.ts", import.meta.url);
const rendererModules = new Set([
  "@pierre/theme/pierre-dark", "@pierre/theme/pierre-light",
  "shiki/core", "shiki/engine/javascript", "shiki/langs",
]);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== source.href || !rendererModules.has(specifier)) return next(specifier, context);
    return { url: pathToFileURL(requireRenderer.resolve(specifier)).href, shortCircuit: true };
  },
});
const originalFetch = globalThis.fetch;
let networkAttempts = 0;
globalThis.fetch = () => {
  networkAttempts++;
  throw new Error("The offline oracle cannot fetch resources.");
};
const decode = text => text.replace(/&#x([a-f\d]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/gi, (_, hex, decimal, named) => {
  if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
  if (decimal !== undefined) return String.fromCodePoint(Number(decimal));
  return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[named];
});

try {
  const { highlight } = await import(source);
  const { bundledLanguages, bundledLanguagesInfo } = await import(pathToFileURL(requireRenderer.resolve("shiki/langs")).href);
  const registry = bundledLanguagesInfo.flatMap(({ id, aliases = [] }) =>
    [id, ...aliases].map(tag => ({ tag, grammar: id }))).sort((a, b) => a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0);
  assert.deepEqual([...new Set(registry.map(({ tag }) => tag))], Object.keys(bundledLanguages).sort());
  const fixture = JSON.parse(await readFile(new URL("../../../../tests/fixtures/rune/code-block-highlight.json", import.meta.url), "utf8"));
  if (process.env.EFFORT_HIGHLIGHT_SHIKI_BENCHMARK) {
    const selected = fixture.syntax.filter(case_ => case_.expectNative);
    const batch = async () => {
      for (const { language, code } of selected) await highlight(code, language);
    };
    const coldStart = performance.now();
    await batch();
    const firstBatchMs = performance.now() - coldStart;
    const iterations = 100;
    const warmStart = performance.now();
    for (let n = 0; n < iterations; n++) await batch();
    await writeFile(process.env.EFFORT_HIGHLIGHT_SHIKI_BENCHMARK, JSON.stringify({
      cases: selected.length, sourceBytesPerBatch: selected.reduce((n, c) => n + Buffer.byteLength(c.code), 0),
      firstBatchMs, iterations, warmTotalMs: performance.now() - warmStart,
    }, null, 2));
  }
  const syntax = [];
  for (const { id, language, code, expectDistinctStyles } of fixture.syntax) {
    const html = await highlight(code, language);
    const lines = [...html.matchAll(/<span class="line">((?:<span(?: style="[^"]*")?>[^<]*<\/span>|[^<])*)<\/span>/g)];
    const inputLines = code.split("\n");
    assert.equal(lines.length, inputLines.length, `${id}: ${html}`);
    let offset = 0;
    const spans = [];
    for (const [i, [, body]] of lines.entries()) {
      let at = offset;
      let actual = "";
      // Plain text lines and styled text runs are the only expected contents of a line.
      for (const token of body.matchAll(/<span(?: style="([^"]*)")?>([^<]*)<\/span>|([^<]+)/g)) {
        const [, style, escaped, plain] = token;
        const value = decode(escaped ?? plain);
        actual += value;
        const end = at + Buffer.byteLength(value);
        const light = style?.match(/--shiki-light:(#[0-9a-f]{6})/i)?.[1];
        const dark = style?.match(/--shiki-dark:(#[0-9a-f]{6})/i)?.[1];
        if (light && dark && end > at) spans.push({ start: at, end, light: light.toLowerCase(), dark: dark.toLowerCase() });
        at = end;
      }
      assert.ok(actual === inputLines[i] || actual === inputLines[i].replace(/\r$/, ""), `${id}: line ${i} changed source`);
      offset += Buffer.byteLength(inputLines[i]) + (i < inputLines.length - 1 ? 1 : 0);
    }
    assert.equal(offset, Buffer.byteLength(code), id);
    assert.equal(new Set(spans.map(s => `${s.light}/${s.dark}`)).size > 1, expectDistinctStyles, id);
    syntax.push({ id, language, spans });
  }
  assert.equal(networkAttempts, 0);
  console.log(JSON.stringify({ syntax, registry, networkAttempts }, null, 2));
} finally {
  globalThis.fetch = originalFetch;
  hooks.deregister();
}
