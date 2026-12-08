// The list as ModelList hands it to Base UI (only the rows shown, unfiltered) renders exactly those rows while a model is
// selected. Given every row plus filteredItems, Base UI rendered every row on open (its query starts as the selected
// value's label, and a query matching it skips filteredItems), and the folded list's renderer threw on rows it lacked.
import assert from "node:assert/strict";
import { test } from "node:test";
// It renders real Base UI: CI runs the tests with no node_modules, so there it is skipped.
const deps = await Promise.all([import("@base-ui/react/combobox"), import("react"), import("react-dom/server")]).catch(() => null);
import { favoriteSections, pickerRows, type ModelGroup } from "./ModelPicker.logic.ts";

const groups: ModelGroup[] = [
  { kind: "claude", agent: "claude", models: [{ id: "opus", label: "Opus 4.1", description: "" }, { id: "haiku", label: "Haiku", description: "" }, { id: "sonnet", label: "Sonnet", description: "" }] },
];

function rendered(query: string, active: string) {
  const [{ Combobox }, { createElement: h }, { renderToString }] = deps!;
  const { main } = favoriteSections(pickerRows(groups, query), ["claude/opus"], active, query);
  const seen: string[] = [];
  renderToString(
    h(
      Combobox.Root<string>,
      { inline: true, open: true, items: main.map((m) => m.key), filter: null, value: active },
      h(Combobox.Input, { value: query }),
      h(Combobox.List, { children: (key: string) => (seen.push(key), h(Combobox.Item, { key, value: key }, key)) }),
    ),
  );
  return { seen, want: main.map((m) => m.key) };
}

test("the list renders our folded rows while a model is selected, and our search's", { skip: !deps && "needs mac-app's node_modules" }, () => {
  const folded = rendered("", "claude/haiku");
  assert.deepEqual(folded.seen, folded.want);
  assert.equal(folded.seen.length, 2); // the favourite and the current model; Sonnet stays folded
  const searched = rendered("Sonnet", "claude/haiku"); // the current model not among the matches
  assert.deepEqual(searched.seen, ["claude/sonnet"]);
});
