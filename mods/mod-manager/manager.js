// Pure logic for the Mods screen: which mods a layout uses, how to take one
// out of a layout without breaking it, and how to put it back.
//
// Kept free of `herdr` imports so it can be tested with plain Node.

/** This mod's own folder name; it can never be disabled from itself. */
export const SELF = "mod-manager";

/** Folder (under the app home) where disabled mods are parked. */
export const DISABLED_DIR = "mods-disabled";

/** State file inside DISABLED_DIR recording what each disable changed. */
export const STATE_FILE = ".mod-manager.json";

/** Root fields of a layout that name one mod. */
const ROOT_FIELDS = ["terminal_menu", "toast"];

/**
 * Names Herdr ships (and rewrites on every start), from `installed.json`.
 * @param {Record<string, unknown>} installed parsed installed.json
 * @returns {{ mods: Set<string>, layouts: Set<string> }}
 */
export function shippedFrom(installed) {
  const mods = new Set();
  const layouts = new Set();
  for (const key of Object.keys(installed ?? {})) {
    if (key.startsWith("layout:")) layouts.add(key.slice("layout:".length));
    else mods.add(key);
  }
  return { mods, layouts };
}

/**
 * Whether a folder name under mods-disabled/ is a parked mod (not a
 * hidden file and not a stale copy kept aside as `<name>.old-<time>`).
 * @param {string} name
 */
export function isParkedName(name) {
  return !name.startsWith(".") && !/\.old-\d+$/.test(name);
}

/**
 * Visits every object node of a layout tree, depth first, with its key path.
 * @param {unknown} node
 * @param {(obj: Record<string, any>, path: (string|number)[]) => void} fn
 * @param {(string|number)[]} [path]
 */
export function walk(node, fn, path = []) {
  if (Array.isArray(node)) {
    node.forEach((child, i) => walk(child, fn, [...path, i]));
    return;
  }
  if (!node || typeof node !== "object") return;
  fn(node, path);
  for (const [key, value] of Object.entries(node)) {
    if (value && typeof value === "object") walk(value, fn, [...path, key]);
  }
}

/**
 * Every place a layout uses a mod: block content, a stack header, and the
 * root's terminal menu, toast and link handlers.
 * @param {object} layout parsed layout JSON
 * @param {string} name mod folder name
 * @returns {{ kind: "block" | "header" | "terminal_menu" | "toast" | "link_handlers", id: string | null, path: (string|number)[] }[]}
 */
export function referencesIn(layout, name) {
  const refs = [];
  walk(layout, (obj, path) => {
    if (obj.content && typeof obj.content === "object" && obj.content.mod === name) {
      refs.push({ kind: "block", id: obj.id ?? null, path });
    }
    if (obj.header === name) refs.push({ kind: "header", id: obj.id ?? null, path });
    if (path.length > 0) return;
    for (const kind of ROOT_FIELDS) if (obj[kind] === name) refs.push({ kind, id: obj.id ?? null, path });
    if (Array.isArray(obj.link_handlers) && obj.link_handlers.includes(name)) refs.push({ kind: "link_handlers", id: obj.id ?? null, path });
  });
  return refs;
}

/**
 * All mod names a layout uses.
 * @param {object} layout
 * @returns {Set<string>}
 */
export function modsUsedBy(layout) {
  const used = new Set();
  walk(layout, (obj, path) => {
    if (obj.content && typeof obj.content === "object" && typeof obj.content.mod === "string") used.add(obj.content.mod);
    if (typeof obj.header === "string" && obj.header !== "tabs") used.add(obj.header);
    if (path.length > 0) return;
    for (const field of ROOT_FIELDS) if (typeof obj[field] === "string") used.add(obj[field]);
    if (Array.isArray(obj.link_handlers)) for (const mod of obj.link_handlers) if (typeof mod === "string") used.add(mod);
  });
  return used;
}

/**
 * The mod a disabled block falls back to: the one it was cloned from, else
 * a mod named like the block's id (block `files` -> mod `files`), if that
 * mod is installed and enabled. Null means: hide the block.
 * @param {string} name the mod being disabled
 * @param {{ cloned_from?: { name?: string } } | null} manifest its mod.json
 * @param {string | null} nodeId the block's id
 * @param {Set<string>} available installed, enabled mod names
 * @returns {string | null}
 */
export function fallbackFor(name, manifest, nodeId, available) {
  const cloned = manifest?.cloned_from?.name;
  if (cloned && cloned !== name && available.has(cloned)) return cloned;
  if (nodeId && nodeId !== name && available.has(nodeId)) return nodeId;
  return null;
}

/** Reads the value at a key path, or undefined. */
function at(root, path) {
  let cur = root;
  for (const key of path) {
    if (cur == null) return undefined;
    cur = cur[key];
  }
  return cur;
}

/**
 * Finds the node a recorded change applies to: by id when it has one (ids
 * survive other edits that shift array indexes), else by its path.
 */
function locate(layout, change) {
  if (change.id) {
    let found = null;
    walk(layout, (obj) => {
      if (!found && obj.id === change.id) found = obj;
    });
    if (found) return found;
  }
  const node = at(layout, change.path);
  return node && typeof node === "object" ? node : null;
}

/** Whether a layout option patches a node by id; Herdr rejects unknown ids there. */
function optionNames(layout, id) {
  return Object.values(layout.options ?? {}).some((option) => Object.values(option?.set ?? {}).some((patch) => patch && id in patch));
}

/** The list holding a node (children or floating) and the node owning it. */
function ownerOf(layout, node) {
  let owner = null;
  walk(layout, (obj) => {
    for (const list of ["children", "floating"]) {
      if (!owner && Array.isArray(obj[list]) && obj[list].includes(node)) owner = { parent: obj, list };
    }
  });
  return owner;
}

/**
 * Removes a block, along with containers it leaves empty and a wrapper that
 * placeInLayout made for it. Null when it has to stay (an option names it).
 * @returns {object | null} the change, for restoreLayout
 */
function removeNode(layout, block, placed) {
  let node = block;
  let owner = ownerOf(layout, node);
  while (owner && owner.list === "children" && owner.parent !== layout && owner.parent.children.length === 1 && ownerOf(layout, owner.parent)) {
    node = owner.parent;
    owner = ownerOf(layout, node);
  }
  if (!owner) return null;
  let named = false;
  walk(node, (obj) => { if (typeof obj.id === "string" && optionNames(layout, obj.id)) named = true; });
  if (named) return null;

  const { parent, list } = owner;
  const index = parent[list].indexOf(node);
  const change = { kind: "remove", id: node.id ?? null, parent: parent.id ?? null, list, index, value: JSON.parse(JSON.stringify(node)) };
  parent[list].splice(index, 1);
  if (list === "floating" && !parent.floating.length) delete parent.floating;
  if (parent.type === "stack" && node.id && parent.active === node.id) {
    if (parent.children[0]?.id) parent.active = parent.children[0].id;
    else delete parent.active;
  }
  const wrapped = list === "children" && parent.children.length === 1 && placed.some((c) => c.kind === "wrap" && c.id === parent.id);
  const outer = wrapped ? ownerOf(layout, parent) : null;
  if (outer) {
    const [only] = parent.children;
    if (parent.size) only.size = parent.size;
    else delete only.size;
    outer.parent[outer.list][outer.parent[outer.list].indexOf(parent)] = only;
  }
  return change;
}

/**
 * Takes a mod out of a layout, in place. Blocks switch to what they replaced
 * or to a fallback mod, else hide (or go, with `remove`); a stack header goes
 * back to the plain `tabs` strip; a terminal menu or toast goes back to what
 * it replaced, else Herdr's.
 * @param {object} layout parsed layout JSON (mutated)
 * @param {string} name mod being disabled
 * @param {(nodeId: string | null) => string | null} fallback
 * @param {{ placed?: object[], available?: Set<string>, remove?: boolean }} [options]
 *   placed: what placeInLayout changed here; available: enabled mods, to check
 *   that a replaced one still exists; remove: the mod is going for good
 * @returns {object[]} changes, to give back to restoreLayout
 */
export function disableInLayout(layout, name, fallback, { placed = [], available = new Set(), remove = false } = {}) {
  const changes = [];
  const going = [];
  for (const ref of referencesIn(layout, name)) {
    const node = at(layout, ref.path);
    if (ROOT_FIELDS.includes(ref.kind)) {
      const before = placed.find((c) => c.kind === "field" && c.field === ref.kind)?.before;
      const after = before && available.has(before) ? before : null;
      if (after) node[ref.kind] = after;
      else delete node[ref.kind];
      changes.push({ kind: ref.kind, id: ref.id, path: ref.path, before: name, after });
    } else if (ref.kind === "link_handlers") {
      const index = node.link_handlers.indexOf(name);
      node.link_handlers = node.link_handlers.filter((mod) => mod !== name);
      changes.push({ kind: ref.kind, id: ref.id, path: ref.path, before: name, index });
    } else if (ref.kind === "header") {
      node.header = "tabs";
      changes.push({ kind: ref.kind, id: ref.id, path: ref.path, before: name, after: "tabs" });
    } else {
      const swap = placed.find((c) => c.kind === "swap" && (c.id ? c.id === ref.id : JSON.stringify(c.path) === JSON.stringify(ref.path)));
      const previous = swap && available.has(swap.before.mod) ? swap.before : null;
      const inserted = placed.some((c) => c.kind === "insert" && c.id === ref.id);
      const to = previous?.mod ?? (inserted ? null : fallback(ref.id));
      const isPaneHeader = ref.path[ref.path.length - 1] === "header";
      if (to) {
        changes.push({ kind: "block", id: ref.id, path: ref.path, before: name, after: to, content: node.content });
        node.content = previous ? JSON.parse(JSON.stringify(previous)) : { ...node.content, mod: to };
      } else if (isPaneHeader) {
        // A pane frame's header ({ content: { mod }, height, ... }) can't be
        // hidden; drop it so panes draw bare, and keep it to put back.
        const parent = at(layout, ref.path.slice(0, -1));
        delete parent.header;
        changes.push({ kind: "drop", id: null, path: ref.path.slice(0, -1), before: name, value: node });
      } else if (remove) {
        going.push(node);
      } else {
        changes.push({ kind: "hide", id: ref.id, path: ref.path, before: name, hidden: node.hidden ?? null });
        node.hidden = true;
      }
    }
  }
  // Last, since removing shifts the paths above; from the end, and recorded
  // the other way round, so restoring puts each back at its own index.
  const removed = [];
  for (const node of going.reverse()) {
    const change = removeNode(layout, node, placed);
    if (change) removed.unshift({ ...change, before: name });
    else if (ownerOf(layout, node)) node.hidden = true;
  }
  return [...changes, ...removed];
}

/**
 * Puts a mod back where disableInLayout took it out, in place. A change the
 * person has since overridden (another mod in that block, the block shown
 * again by hand) is left as they made it.
 * @param {object} layout parsed layout JSON (mutated)
 * @param {object[]} changes from disableInLayout
 * @returns {number} how many changes were restored
 */
export function restoreLayout(layout, changes) {
  let restored = 0;
  for (const change of changes ?? []) {
    if (ROOT_FIELDS.includes(change.kind)) {
      if ((layout[change.kind] ?? null) === (change.after ?? null)) {
        layout[change.kind] = change.before;
        restored++;
      }
      continue;
    }
    if (change.kind === "link_handlers") {
      const handlers = (layout.link_handlers ??= []);
      if (!handlers.includes(change.before)) {
        handlers.splice(change.index, 0, change.before);
        restored++;
      }
      continue;
    }
    if (change.kind === "remove") {
      const parent = change.parent ? locate(layout, { id: change.parent, path: [] }) : layout;
      let there = false;
      walk(layout, (obj) => { if (change.id && obj.id === change.id) there = true; });
      if (parent && !there) {
        (parent[change.list] ??= []).splice(change.index, 0, change.value);
        restored++;
      }
      continue;
    }
    const node = locate(layout, change);
    if (!node) continue;
    if (change.kind === "drop") {
      if (node.header == null) {
        node.header = change.value;
        restored++;
      }
    } else if (change.kind === "header") {
      if (node.header === change.after) {
        node.header = change.before;
        restored++;
      }
    } else if (change.kind === "block") {
      if (node.content?.mod === change.after) {
        // Records from before 0.3 have no `content`.
        node.content = change.content ?? { ...node.content, mod: change.before };
        restored++;
      }
    } else if (change.kind === "hide") {
      if (node.content?.mod === change.before && node.hidden === true) {
        if (change.hidden == null) delete node.hidden;
        else node.hidden = change.hidden;
        restored++;
      }
    }
  }
  return restored;
}

/**
 * Other mods whose code names this one (an overlay they open, an asset
 * path, a presence check), from their source text.
 * @param {string} name
 * @param {Record<string, string>} sources mod name -> concatenated .js text
 * @returns {string[]}
 */
export function usedByMods(name, sources) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(["'\`/])${escaped}(["'\`/.])`);
  return Object.entries(sources)
    .filter(([other, text]) => other !== name && pattern.test(text))
    .map(([other]) => other)
    .sort();
}

/**
 * Key bindings that run this mod's commands (`<name>.<command>`) or open it
 * (`mod.open:<name>`).
 * @param {string} name
 * @param {Record<string, Record<string, string>>} keys parsed keys.json
 * @returns {string[]} the bound keys
 */
export function keysFor(name, keys) {
  const bound = [];
  for (const scope of Object.values(keys ?? {})) {
    if (!scope || typeof scope !== "object") continue;
    for (const [key, command] of Object.entries(scope)) {
      if (typeof command !== "string") continue;
      if (command.startsWith(`${name}.`) || command === `mod.open:${name}`) bound.push(key);
    }
  }
  return bound;
}
