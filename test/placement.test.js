import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spotFromRecipe, placeInLayout, originOf } from "../mods/mod-manager/placement.js";
import { disableInLayout, restoreLayout, fallbackFor, referencesIn } from "../mods/mod-manager/manager.js";

const block = (id, mod, size) => ({ id, type: "block", content: { mod }, ...(size ? { size } : {}) });

/** A personal layout shaped like a clone of Herdr's, with custom pieces. */
const personal = () => ({
  id: "root",
  type: "row",
  toast: "toast-plus",
  children: [
    {
      id: "sidebar",
      type: "column",
      children: [
        { id: "lists", type: "column", children: [block("spaces", "spaces-plus"), block("agents", "agents")] },
        block("sidebar-footer", "workspace-chrome", { px: 69 }),
      ],
    },
    {
      id: "work",
      type: "column",
      children: [
        { id: "main", type: "block", content: { tab: "active" } },
        block("status", "workspace-status", { px: 28 }),
      ],
    },
  ],
});

const manifests = {
  spaces: {}, agents: {}, toast: {}, "workspace-chrome": {}, "workspace-status": {},
  "spaces-plus": { cloned_from: { name: "spaces" } },
  "toast-plus": { cloned_from: { name: "toast" } },
};
const available = new Set(Object.keys(manifests));
const find = (layout, id) => {
  if (layout.id === id) return layout;
  for (const c of layout.children ?? []) {
    const hit = find(c, id);
    if (hit) return hit;
  }
  return null;
};
const place = (layout, mod) => placeInLayout(layout, { manifest: {}, ...mod }, { ...manifests, [mod.name]: mod.manifest ?? {} });
const takeOut = (layout, mod, placed, remove = true) =>
  disableInLayout(layout, mod.name, (id) => fallbackFor(mod.name, mod.manifest, id, available), { placed: placed.changes, available, remove });

describe("spotFromRecipe", () => {
  it("reads the block, keeping only known fields", () => {
    const spot = spotFromRecipe('In the status bar:\n```json\n{ "id": "att", "type": "block", "hidden": true, "content": { "mod": "x", "props": { "a": 1 } }, "size": { "px": 90 }, "evil": 1 }\n```', "x");
    assert.deepEqual(spot.node, { id: "att", props: { a: 1 }, size: { px: 90 } });
    assert.equal(spot.zone, "status");
  });

  it("takes a bare content object, a toast, and no block at all", () => {
    assert.deepEqual(spotFromRecipe('use `"content": { "mod": "x" }` in the sidebar', "x").node, {});
    assert.equal(spotFromRecipe('set `"toast": "x"`', "x").toast, true);
    assert.equal(spotFromRecipe("{ not json } {", "x").node, null);
    assert.equal(spotFromRecipe('`"args": { "name": "X", "mod": "x" }`', "x").node, null);
  });
});

describe("originOf", () => {
  it("follows clones and survives a loop", () => {
    assert.equal(originOf("spaces-plus", manifests), "spaces");
    assert.ok(originOf("a", { a: { cloned_from: { name: "b" } }, b: { cloned_from: { name: "a" } } }));
  });
});

describe("install then delete", () => {
  const recipe = (text) => spotFromRecipe(text, "new");
  for (const [title, mod, check] of [
    ["plain mod under the sidebar lists", {}, (l) => assert.deepEqual(find(l, "lists").children.map((c) => c.id), ["spaces", "agents", "new"])],
    ["clone in place of the person's clone", { manifest: { cloned_from: { name: "spaces" } } }, (l) => assert.equal(find(l, "spaces").content.mod, "new")],
    ["toast clone", { manifest: { cloned_from: { name: "toast" } } }, (l) => assert.equal(l.toast, "new")],
    ["status block, wrapping a lone status bar", { spot: recipe('status bar: {"id":"n","content":{"mod":"new"},"size":{"px":80}}') }, (l) => {
      const row = find(l, "status-row");
      assert.deepEqual(row.children.map((c) => c.id), ["status", "n"]);
      assert.deepEqual(row.size, { px: 28 });
    }],
    ["floating block", { spot: recipe('{"id":"n","content":{"mod":"new"},"edge":"right"}') }, (l) => assert.equal(l.floating[0].edge, "right")],
    ["side panel, beside the terminals", { spot: recipe('in the `panel-body` stack: {"id":"n","content":{"mod":"new"}}') }, (l) => assert.deepEqual(find(l, "main-row").children.map((c) => c.id), ["main", "n"])],
  ]) {
    it(title, () => {
      const layout = personal();
      const full = { name: "new", ...mod };
      const placed = place(layout, full);
      assert.ok(placed.where);
      check(layout);
      takeOut(layout, full, placed);
      assert.deepEqual(layout, personal());
    });
  }

  it("adds nothing for dialogs, helpers, link handlers and mods already there", () => {
    for (const mod of [{ name: "new", manifest: { overlay: {} } }, { name: "new", companion: true }, { name: "new", manifest: { link_handlers: [{}] } }, { name: "agents" }]) {
      const layout = personal();
      assert.equal(place(layout, mod), null);
      assert.deepEqual(layout, personal());
    }
  });

  it("gives a status bar clone its own row where there is none", () => {
    const layout = personal();
    find(layout, "work").children.pop();
    place(layout, { name: "new", manifest: { cloned_from: { name: "workspace-status" } } });
    assert.equal(find(layout, "work").children.at(-1).content.mod, "new");
  });

  it("falls back to the original when the replaced mod is gone", () => {
    const layout = personal();
    const mod = { name: "new", manifest: { cloned_from: { name: "spaces" } } };
    const placed = place(layout, mod);
    disableInLayout(layout, "new", (id) => fallbackFor("new", mod.manifest, id, available), { placed: placed.changes, available: new Set(["spaces"]), remove: true });
    assert.equal(find(layout, "spaces").content.mod, "spaces");
  });

  it("turning off and on keeps the spot", () => {
    for (const mod of [{ name: "new" }, { name: "new", manifest: { cloned_from: { name: "spaces" } } }]) {
      const layout = personal();
      const placed = place(layout, mod);
      const on = structuredClone(layout);
      restoreLayout(layout, takeOut(layout, mod, placed, false));
      assert.deepEqual(layout, on);
    }
  });
});

describe("removing", () => {
  it("goes with containers it empties, and fixes the stack's active child", () => {
    const layout = { id: "root", type: "row", children: [
      { id: "s", type: "stack", active: "b", children: [block("a", "agents"), block("b", "new")] },
      { id: "col", type: "column", children: [block("c", "new")] },
    ] };
    const before = structuredClone(layout);
    const changes = disableInLayout(layout, "new", () => null, { remove: true });
    assert.deepEqual(layout.children.map((c) => c.id), ["s"]);
    assert.equal(layout.children[0].active, "a");
    restoreLayout(layout, changes);
    assert.equal(referencesIn(layout, "new").length, 2);
    assert.deepEqual(layout.children.map((c) => c.id), before.children.map((c) => c.id));
  });

  it("hides a block that a layout option names", () => {
    const layout = { id: "root", type: "row", options: { o: { set: { on: { n: { hidden: false } } } } }, children: [block("n", "new"), block("a", "agents")] };
    disableInLayout(layout, "new", () => null, { remove: true });
    assert.equal(layout.children[0].hidden, true);
  });
});
