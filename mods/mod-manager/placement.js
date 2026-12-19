// Pure logic for putting a freshly installed mod into a layout, somewhere it
// can be seen. Taking it out again is disableInLayout's job (manager.js),
// which reads the changes recorded here.
//
// Almost every published mod says `"place": "none"`, so Herdr docks nothing.
// What it is comes from mod.json (a clone replaces the piece it was cloned
// from) and from the JSON block its RECIPE.md shows, when there is one.
//
// Kept free of `herdr` imports so it can be tested with plain Node.

import { referencesIn, walk } from "./manager.js";

/** Block ids that name one of Herdr's own pieces: a recipe using one replaces it. */
const PIECES = new Set(["spaces", "agents", "files", "changes", "tabs", "status"]);

/** Longest JSON snippet read from a recipe. */
const SNIPPET_MAX = 4000;

/** Words that tell where in the window a recipe wants its block. */
const ZONES = [
  ["status", /status[- ]?(?:bar|row|block|line)/gi],
  ["side", /panel-body|side panel|right-hand|files\s*(?:\/|and)\s*changes/gi],
  ["sidebar", /sidebar/gi],
];

const clone = (value) => JSON.parse(JSON.stringify(value));
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isPx = (v) => Number.isFinite(v) && v >= 0 && v <= 2000;

/** The JSON object starting at text[start], with its end; null when it isn't one. */
function jsonAt(text, start) {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length && i - start < SNIPPET_MAX; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return { value: JSON.parse(text.slice(start, i + 1)), end: i + 1 };
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** The zone named closest before `index`, else first after it, else null. */
function zoneNear(text, index) {
  let before = null;
  let after = null;
  for (const [zone, words] of ZONES) {
    for (const m of text.matchAll(words)) {
      if (m.index < index) {
        if (!before || m.index > before.index) before = { zone, index: m.index };
      } else if (!after || m.index < after.index) after = { zone, index: m.index };
    }
  }
  return (before ?? after)?.zone ?? null;
}

/**
 * Where a mod's recipe wants it. A recipe is someone else's text, so only
 * known layout fields are kept, and the block always shows the mod itself.
 * @param {string | null} recipe RECIPE.md
 * @param {string} name the mod's published folder name
 * @returns {{ node: object | null, zone: string | null, toast: boolean, terminal_menu: boolean }}
 */
export function spotFromRecipe(recipe, name) {
  const text = recipe ?? "";
  let full = null;
  let bare = null;
  for (let i = text.indexOf("{"); i !== -1; i = text.indexOf("{", i)) {
    const found = jsonAt(text, i);
    if (!found) {
      i++;
      continue;
    }
    const at = i;
    walk(found.value, (obj) => {
      if (isObject(obj.content) && obj.content.mod === name) full ??= { obj, at };
      else if (obj.mod === name && Object.keys(obj).every((k) => k === "mod" || k === "props")) bare ??= { obj: { content: obj }, at };
    });
    i = found.end;
  }
  // A block shown as a fragment: `"content": { "mod": "x" }` parses as bare.
  const best = full ?? bare;
  const names = (field) => new RegExp(`"${field}"\\s*:\\s*"${name.replace(/[^\w-]/g, "\\$&")}"`).test(text);
  let node = null;
  if (best) {
    const { obj } = best;
    node = {};
    if (typeof obj.id === "string" && /^[\w:.-]{1,64}$/.test(obj.id)) node.id = obj.id;
    if (isObject(obj.content.props)) node.props = obj.content.props;
    if (isPx(obj.size?.px)) node.size = { px: obj.size.px };
    else if (obj.size?.weight > 0 && obj.size.weight <= 10) node.size = { weight: obj.size.weight };
    for (const key of ["min", "max", "peek"]) if (isPx(obj[key])) node[key] = obj[key];
    if (["top", "right", "bottom", "left"].includes(obj.edge)) node.edge = obj.edge;
    if (["start", "center", "end"].includes(obj.align)) node.align = obj.align;
  }
  return { node, zone: zoneNear(text, best ? best.at : 0), toast: names("toast"), terminal_menu: names("terminal_menu") };
}

/**
 * The mod at the start of a chain of clones (`spaces-plus` -> `spaces`).
 * @param {string} name
 * @param {Record<string, { cloned_from?: { name?: string } }>} manifests
 */
export function originOf(name, manifests) {
  const seen = new Set();
  let cur = name;
  while (!seen.has(cur)) {
    seen.add(cur);
    cur = manifests[cur]?.cloned_from?.name || cur;
  }
  return cur;
}

/** Every node that has children, with the node's own parent chain. */
function chainTo(root, test) {
  const visit = (node, chain) => {
    if (!isObject(node)) return null;
    if (test(node)) return [...chain, node];
    for (const child of node.children ?? []) {
      const found = visit(child, [...chain, node]);
      if (found) return found;
    }
    return null;
  };
  return visit(root, []);
}

/** `base`, or `base-2`, ...: an id no node of the layout has. */
function freeId(layout, base) {
  const ids = new Set();
  walk(layout, (obj) => typeof obj.id === "string" && ids.add(obj.id));
  if (!ids.has(base)) return base;
  for (let i = 2; ; i++) if (!ids.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** Puts a node inside a new row/column that takes over its place and size. */
function wrap(layout, parent, node, type, changes) {
  const wrapper = { id: freeId(layout, `${node.id ?? "block"}-${type}`), type, children: [node] };
  if (node.size) wrapper.size = node.size;
  node.size = { weight: 1 };
  parent.children[parent.children.indexOf(node)] = wrapper;
  changes.push({ kind: "wrap", id: wrapper.id });
  return wrapper;
}

const isTabs = (n) => n.content?.tab === "active";

/** Beside the terminals, like Herdr's own `"place": "right"`. */
function besideWork(layout, block, changes, end = true) {
  const chain = chainTo(layout, isTabs);
  if (!chain || chain.length < 2) return false;
  let row = chain.slice(0, -1).reverse().find((n) => n.type === "row");
  // The window's outermost row holds the sidebar; only use it if it is the parent.
  if (!row || (row === layout && chain[chain.length - 2] !== layout)) {
    row = wrap(layout, chain[chain.length - 2], chain[chain.length - 1], "row", changes);
  }
  block.size = block.size?.px >= 160 ? block.size : { px: 320 };
  block.min ??= Math.min(240, block.size.px);
  row.children.splice(end ? row.children.length : 0, 0, block);
  return true;
}

/** In the sidebar, under its lists and above its footer. */
function inSidebar(layout, block, isList) {
  const chain = chainTo(layout, (n) => n.id === "sidebar" && n.type === "column");
  if (!chain) return false;
  const sidebar = chain[chain.length - 1];
  const lists = chainTo(sidebar, (n) => n.type === "block" && isList(n));
  const parent = lists ? lists[lists.length - 2] : sidebar;
  let at = parent.children.length;
  if (lists) at = parent.children.reduce((last, n, i) => (isList(n) ? i + 1 : last), at);
  else if (/foot/.test(parent.children[at - 1]?.id ?? "")) at--;
  block.size ??= { px: 140 };
  if (block.size.px !== 0) block.min ??= Math.min(60, block.size.px ?? 60);
  parent.children.splice(at, 0, block);
  return true;
}

/** In the thin bar at the bottom, at its right end. */
function inStatus(layout, block, changes) {
  const chain = chainTo(layout, (n) => n.id === "status");
  if (!chain || chain.length < 2) return false;
  let row = chain[chain.length - 1];
  if (row.type === "block") row = wrap(layout, chain[chain.length - 2], row, "row", changes);
  if (row.type !== "row") return false;
  block.size ??= { px: 120 };
  row.children.push(block);
  return true;
}

/** Whether a mod is opened by itself (dialog, palette), so it needs no block. */
const opensItself = (manifest) => Boolean(manifest?.overlay) || Boolean(manifest?.palette?.length);

/**
 * Puts a mod into a layout, in place, where it can be seen.
 * @param {object} layout parsed layout JSON (mutated)
 * @param {{ name: string, manifest: object | null, spot?: object | null, companion?: boolean }} mod
 *   spot: from spotFromRecipe; companion: only other mods use it
 * @param {Record<string, object>} manifests every installed mod's mod.json
 * @returns {{ changes: object[], where: string } | null} null: nothing to add.
 *   Keep `changes`: disableInLayout uses them to put back what was replaced.
 */
export function placeInLayout(layout, { name, manifest, spot = null, companion = false }, manifests) {
  if (referencesIn(layout, name).length) return null;
  const changes = [];
  const where = [];
  const result = () => (changes.length ? { changes, where: where.join("; ") } : null);

  const cloned = manifest?.cloned_from?.name;
  const origin = cloned ? originOf(cloned, manifests) : null;

  // Pieces named on the layout's root.
  for (const [field, piece, label] of [["toast", "toast", "notifications"], ["terminal_menu", "menu", "the terminal menu"]]) {
    if (!spot?.[field] && origin !== piece) continue;
    changes.push({ kind: "field", field, before: layout[field] ?? null });
    where.push(layout[field] ? `replaces ${layout[field]} for ${label}` : `draws ${label}`);
    layout[field] = name;
    if (origin === piece) return result();
  }

  // A replacement for a piece already on screen.
  const swap = (test, keepProps) => {
    const hits = [];
    walk(layout, (obj, path) => {
      if (typeof obj.content?.mod === "string" && test(obj)) hits.push({ obj, path });
    });
    const replaced = new Set();
    for (const { obj, path } of hits) {
      changes.push({ kind: "swap", id: obj.id ?? null, path, before: clone(obj.content) });
      replaced.add(obj.content.mod);
      const props = spot?.node?.props ?? (keepProps(obj) ? obj.content.props : null);
      obj.content = props ? { mod: name, props: clone(props) } : { mod: name };
    }
    if (hits.length) where.push(`replaces ${[...replaced].join(", ")}`);
    return hits.length > 0;
  };
  const sameOrigin = (obj) => originOf(obj.content.mod, manifests) === origin;
  if (origin) {
    if (swap(sameOrigin, () => true)) return result();
    if (PIECES.has(origin) && swap((obj) => obj.id === origin, () => false)) return result();
  }
  const wanted = spot?.node;
  if (wanted && PIECES.has(wanted.id) && swap((obj) => obj.id === wanted.id, () => false)) return result();

  let place = ["left", "right", "top", "bottom"].includes(manifest?.place) ? manifest.place : null;
  // A status bar in a layout that has none (Herdr's own) gets its own row.
  if (origin === "workspace-status" && !wanted && !place) place = "bottom";
  // A clone of a piece this layout doesn't show, a dialog, a helper: no block.
  // Link handlers are added to the layout by Herdr itself.
  if (!wanted && !place && (origin || companion || opensItself(manifest) || manifest?.link_handlers)) return result();

  const block = { id: freeId(layout, wanted?.id ?? name), type: "block", content: { mod: name } };
  if (wanted?.props) block.content.props = clone(wanted.props);
  const added = (text) => {
    changes.push({ kind: "insert", id: block.id });
    where.push(text);
    return result();
  };

  if (wanted?.edge && !place) {
    delete block.type;
    for (const key of ["edge", "align", "peek"]) if (wanted[key] != null) block[key] = wanted[key];
    (layout.floating ??= []).push(block);
    return added(`floating at the ${wanted.edge}`);
  }
  if (wanted?.size) block.size = { ...wanted.size };
  for (const key of ["min", "max"]) if (wanted?.[key] != null) block[key] = wanted[key];
  if (!block.size && isPx(manifest?.size)) block.size = { px: manifest.size };

  if ((place === "top" || place === "bottom") && layout.type === "column") {
    block.size ??= { px: 28 };
    layout.children.splice(place === "top" ? 0 : layout.children.length, 0, block);
    return added(`at the ${place}`);
  }
  if (place === "top" || place === "bottom") {
    const chain = chainTo(layout, isTabs);
    const column = chain?.slice(0, -1).find((n) => n.type === "column");
    if (column) {
      block.size ??= { px: 28 };
      column.children.splice(place === "top" ? 0 : column.children.length, 0, block);
      return added(`at the ${place}`);
    }
  }
  if (place === "left" && besideWork(layout, block, changes, false)) return added("docked left of the terminals");

  const zone = place ? "side" : spot?.zone ?? (manifest?.size >= 240 ? "side" : "sidebar");
  const isList = (n) => n.id === "spaces" || n.id === "agents" || ["spaces", "agents"].includes(originOf(n.content?.mod, manifests));
  // A block for the Files/Changes stack goes beside the terminals instead:
  // in the stack it stays hidden unless the tab bar has a button for it.
  if (zone === "status" && inStatus(layout, block, changes)) return added("in the status bar");
  if (zone !== "side" && inSidebar(layout, block, isList)) return added("in the sidebar");
  if (besideWork(layout, block, changes)) return added("docked right of the terminals");
  if (inSidebar(layout, block, isList)) return added("in the sidebar");
  return result();
}
