import assert from "node:assert/strict";
import { test } from "node:test";
import type { SettingRow } from "./effort.ts";
import { favoritesFrom, toggleFavorite } from "./favorites.ts";

const row = (value: unknown): SettingRow => ({ key: "burst.model_favorites", value, area: "Burst", source: "global", problem: "" });

test("favourites come from the global setting; anything malformed is dropped", () => {
  assert.deepEqual(favoritesFrom([row(["claude/opus", "codex/gpt-test", "opus", "/x", "Bad/x", "claude/--x y", 3])]), ["claude/opus", "codex/gpt-test"]);
  assert.deepEqual(favoritesFrom([row("claude/opus")]), []);
  assert.deepEqual(favoritesFrom([]), []);
});

test("a toggle adds once, removes, and refuses what is not a kind, a model id and a boolean", () => {
  assert.deepEqual(toggleFavorite([], "claude", "opus[1m]", true), ["claude/opus[1m]"]);
  assert.deepEqual(toggleFavorite(["claude/opus"], "claude", "opus", true), ["claude/opus"]);
  assert.deepEqual(toggleFavorite(["claude/opus", "codex/gpt-test"], "claude", "opus", false), ["codex/gpt-test"]);
  for (const [k, m, on] of [["Claude", "opus", true], ["claude/x", "opus", true], ["claude", "-rf", true], ["claude", "a b", true], ["claude", "opus", "yes"], [null, "opus", true], ["claude", "x".repeat(201), true]])
    assert.throws(() => toggleFavorite([], k, m, on), `${k} ${m} ${on}`);
  assert.throws(() => toggleFavorite(Array.from({ length: 200 }, (_, i) => `claude/m${i}`), "claude", "new", true));
});
