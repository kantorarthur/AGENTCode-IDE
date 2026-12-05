// The editor area as side-by-side groups, each with its own tabs: files and agent chats. Pure
// functions on a Layout value; the store keeps the layout and the active file and agent in step.
// A tab is in one group at most. Opening an agent next to code splits the area in two.

export type PaneKey = string;

export const fileKey = (path: string): PaneKey => `file:${path}`;
export const agentKey = (id: string): PaneKey => `agent:${id}`;

export type PaneItem = { kind: "file"; path: string } | { kind: "agent"; id: string };

export function parseKey(key: PaneKey): PaneItem {
  const colon = key.indexOf(":");
  const kind = key.slice(0, colon);
  const value = key.slice(colon + 1);
  return kind === "agent" ? { kind: "agent", id: value } : { kind: "file", path: value };
}

export interface EditorGroup {
  id: string;
  keys: PaneKey[];
  active: PaneKey | null;
}

export interface Layout {
  groups: EditorGroup[];
  /** Share of the width of each group, in the order of groups; they add up to 1. */
  sizes: number[];
  focused: string;
}

export const MAX_GROUPS = 4;

/** Where a dragged tab is dropped: beside a group, or into it (at a position, or at the end). */
export type DropZone = "left" | "right" | "center" | { index: number };

let nextId = 1;
const newGroupId = () => `group-${nextId++}`;

export function emptyLayout(): Layout {
  const id = newGroupId();
  return { groups: [{ id, keys: [], active: null }], sizes: [1], focused: id };
}

const kindOf = (key: PaneKey | null) => (key ? parseKey(key).kind : null);

export function groupOf(layout: Layout, key: PaneKey): EditorGroup | undefined {
  return layout.groups.find((group) => group.keys.includes(key));
}

/** The tab shown in each group. */
export function visibleKeys(layout: Layout): PaneKey[] {
  return layout.groups.map((group) => group.active).filter((key): key is PaneKey => key !== null);
}

function withGroup(layout: Layout, groupId: string, change: (group: EditorGroup) => EditorGroup): Layout {
  return { ...layout, groups: layout.groups.map((group) => (group.id === groupId ? change(group) : group)) };
}

/** Adds a key after the group's active tab (or at index) and shows it. */
function insertInto(group: EditorGroup, key: PaneKey, index?: number): EditorGroup {
  const keys = group.keys.filter((candidate) => candidate !== key);
  const at = index ?? (group.active ? keys.indexOf(group.active) + 1 : keys.length);
  keys.splice(Math.max(0, Math.min(at, keys.length)), 0, key);
  return { ...group, keys, active: key };
}

/** A new group with one tab, beside a group; it takes half of that group's width. */
function splitBeside(layout: Layout, targetId: string, side: "left" | "right", key: PaneKey): Layout {
  const index = layout.groups.findIndex((group) => group.id === targetId);
  if (index === -1) {
    return layout;
  }
  const group: EditorGroup = { id: newGroupId(), keys: [key], active: key };
  const groups = [...layout.groups];
  const sizes = [...layout.sizes];
  const half = (sizes[index] ?? 1) / 2;
  sizes[index] = half;
  const at = side === "left" ? index : index + 1;
  groups.splice(at, 0, group);
  sizes.splice(at, 0, half);
  return { groups, sizes, focused: group.id };
}

/** Drops empty groups (one group always stays); their width goes to the neighbour. */
function tidy(layout: Layout): Layout {
  let groups = layout.groups;
  let sizes = layout.sizes.length === groups.length ? [...layout.sizes] : groups.map(() => 1 / groups.length);
  for (let index = groups.length - 1; index >= 0 && groups.length > 1; --index) {
    if (groups[index]!.keys.length === 0) {
      const neighbour = index > 0 ? index - 1 : 1;
      sizes[neighbour] = (sizes[neighbour] ?? 0) + (sizes[index] ?? 0);
      groups = groups.filter((_, position) => position !== index);
      sizes = sizes.filter((_, position) => position !== index);
    }
  }
  const total = sizes.reduce((sum, size) => sum + size, 0) || 1;
  sizes = sizes.map((size) => size / total);
  const focused = groups.some((group) => group.id === layout.focused) ? layout.focused : (groups[0]?.id ?? layout.focused);
  return { groups, sizes, focused };
}

function removeFromGroup(group: EditorGroup, key: PaneKey): EditorGroup {
  const index = group.keys.indexOf(key);
  if (index === -1) {
    return group;
  }
  const keys = group.keys.filter((candidate) => candidate !== key);
  const active = group.active === key ? (keys[Math.min(index, keys.length - 1)] ?? null) : group.active;
  return { ...group, keys, active };
}

/** Shows a tab: where it already is, or in the group that fits it. An agent opened next to code
 * gets its own group on the right; a file opened next to a chat goes left of it. */
export function show(layout: Layout, key: PaneKey, groupId?: string): Layout {
  const existing = groupOf(layout, key);
  if (existing && (!groupId || groupId === existing.id)) {
    return { ...withGroup(layout, existing.id, (group) => ({ ...group, active: key })), focused: existing.id };
  }
  if (groupId) {
    const moved = existing ? withGroup(layout, existing.id, (group) => removeFromGroup(group, key)) : layout;
    return tidy({ ...withGroup(moved, groupId, (group) => insertInto(group, key)), focused: groupId });
  }
  const focused = layout.groups.find((group) => group.id === layout.focused) ?? layout.groups[0]!;
  const kind = kindOf(key);
  let target: EditorGroup | undefined;
  if (kind === "agent") {
    target = layout.groups.find((group) => kindOf(group.active) === "agent");
    if (!target) {
      if (kindOf(focused.active) === "file" && layout.groups.length < MAX_GROUPS) {
        return splitBeside(layout, focused.id, "right", key);
      }
      target = focused;
    }
  } else {
    target = kindOf(focused.active) !== "agent" ? focused : layout.groups.find((group) => kindOf(group.active) !== "agent");
    if (!target) {
      if (layout.groups.length < MAX_GROUPS) {
        return splitBeside(layout, focused.id, "left", key);
      }
      target = focused;
    }
  }
  return { ...withGroup(layout, target.id, (group) => insertInto(group, key)), focused: target.id };
}

/** Removes a tab from every group. */
export function remove(layout: Layout, key: PaneKey): Layout {
  if (!groupOf(layout, key)) {
    return layout;
  }
  return tidy({ ...layout, groups: layout.groups.map((group) => removeFromGroup(group, key)) });
}

/** Removes the tabs the test rejects (closed files, removed agents). */
export function keep(layout: Layout, test: (key: PaneKey) => boolean): Layout {
  let next = layout;
  for (const group of layout.groups) {
    for (const key of group.keys) {
      if (!test(key)) {
        next = remove(next, key);
      }
    }
  }
  return next;
}

/** A dragged tab dropped on a group: beside it (a new group), or into it. */
export function drop(layout: Layout, key: PaneKey, targetId: string, zone: DropZone): Layout {
  const source = groupOf(layout, key);
  const target = layout.groups.find((group) => group.id === targetId);
  if (!source || !target) {
    return layout;
  }
  if (zone === "left" || zone === "right") {
    // Splitting a group with only this tab would move it next to itself.
    if (source.id === target.id && source.keys.length === 1) {
      return layout;
    }
    if (layout.groups.length >= MAX_GROUPS && !(source.keys.length === 1)) {
      return show(layout, key, target.id);
    }
    const without = { ...layout, groups: layout.groups.map((group) => (group.id === source.id ? removeFromGroup(group, key) : group)) };
    return tidy(splitBeside(without, target.id, zone, key));
  }
  const index = zone === "center" ? undefined : zone.index;
  const without = withGroup(layout, source.id, (group) => removeFromGroup(group, key));
  // Reordering in the same group: positions after the tab shift by one once it is taken out.
  const adjusted = source.id === target.id && index !== undefined && index > source.keys.indexOf(key) ? index - 1 : index;
  return tidy({ ...withGroup(without, target.id, (group) => insertInto(group, key, adjusted ?? group.keys.length)), focused: target.id });
}

export function focus(layout: Layout, groupId: string): Layout {
  return layout.groups.some((group) => group.id === groupId) ? { ...layout, focused: groupId } : layout;
}

/** Moves the border between group index and index+1, keeping each group at least `minimum` wide. */
export function resize(layout: Layout, index: number, share: number, minimum = 0.12): Layout {
  const sizes = [...layout.sizes];
  const pair = (sizes[index] ?? 0) + (sizes[index + 1] ?? 0);
  const left = Math.min(pair - minimum, Math.max(minimum, share));
  sizes[index] = left;
  sizes[index + 1] = pair - left;
  return { ...layout, sizes };
}
