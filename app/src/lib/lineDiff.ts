// Line diff for the change cards in the agent's chat: Myers' algorithm on the lines that differ,
// after the common start and end are set aside. A very large difference falls back to "all of the
// middle removed, all of the new middle added", which keeps the counts right enough and the UI fast.

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
  /** Line number in the old file (same, del) or the new one (add). */
  number: number;
}

export interface LineDiff {
  lines: DiffLine[];
  added: number;
  removed: number;
}

const MAX_EDITS = 2000;

function splitLines(text: string): string[] {
  if (text === "") {
    return [];
  }
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

type Edit = { kind: "same" | "add" | "del"; oldIndex: number; newIndex: number };

/** The shortest edit script between a and b, or null when it needs more than maxEdits edits. */
function myers(a: string[], b: string[], maxEdits: number): Edit[] | null {
  const n = a.length;
  const m = b.length;
  const offset = n + m + 1;
  const v = new Int32Array(2 * offset + 1);
  // trace[d] holds v for k in [-d, d] as it was before step d.
  const trace: Int32Array[] = [];
  for (let d = 0; d <= Math.min(n + m, maxEdits); ++d) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        ++x;
        ++y;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        return backtrack(trace, n, m);
      }
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], n: number, m: number): Edit[] {
  const edits: Edit[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; --d) {
    const before = trace[d]!;
    const at = (k: number) => before[k + d]!;
    const k = x - y;
    if (d === 0) {
      while (x > 0 && y > 0) {
        edits.push({ kind: "same", oldIndex: --x, newIndex: --y });
      }
      break;
    }
    const previousK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const previousX = at(previousK);
    const previousY = previousX - previousK;
    while (x > previousX && y > previousY) {
      edits.push({ kind: "same", oldIndex: --x, newIndex: --y });
    }
    if (x === previousX) {
      edits.push({ kind: "add", oldIndex: x, newIndex: --y });
    } else {
      edits.push({ kind: "del", oldIndex: --x, newIndex: y });
    }
    x = previousX;
    y = previousY;
  }
  return edits.reverse();
}

export function diffLines(original: string, modified: string): LineDiff {
  const a = splitLines(original);
  const b = splitLines(modified);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    ++start;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    --endA;
    --endB;
  }

  const lines: DiffLine[] = [];
  for (let index = 0; index < start; ++index) {
    lines.push({ kind: "same", text: a[index]!, number: index + 1 });
  }
  const middleA = a.slice(start, endA);
  const middleB = b.slice(start, endB);
  const edits = myers(middleA, middleB, MAX_EDITS);
  if (edits) {
    for (const edit of edits) {
      if (edit.kind === "add") {
        lines.push({ kind: "add", text: middleB[edit.newIndex]!, number: start + edit.newIndex + 1 });
      } else {
        lines.push({ kind: edit.kind, text: middleA[edit.oldIndex]!, number: start + edit.oldIndex + 1 });
      }
    }
  } else {
    middleA.forEach((text, index) => lines.push({ kind: "del", text, number: start + index + 1 }));
    middleB.forEach((text, index) => lines.push({ kind: "add", text, number: start + index + 1 }));
  }
  for (let index = endA; index < a.length; ++index) {
    lines.push({ kind: "same", text: a[index]!, number: index + 1 });
  }
  const added = lines.filter((line) => line.kind === "add").length;
  const removed = lines.filter((line) => line.kind === "del").length;
  return { lines, added, removed };
}

/** The changed lines with some context around them, at most maxLines rows; "…" rows mark gaps. */
export function previewLines(diff: LineDiff, context = 1, maxLines = 12): (DiffLine | null)[] {
  const keep = new Set<number>();
  diff.lines.forEach((line, index) => {
    if (line.kind !== "same") {
      for (let near = index - context; near <= index + context; ++near) {
        keep.add(near);
      }
    }
  });
  const rows: (DiffLine | null)[] = [];
  let previous = -1;
  for (let index = 0; index < diff.lines.length && rows.length < maxLines; ++index) {
    if (!keep.has(index)) {
      continue;
    }
    if (previous !== -1 && index !== previous + 1) {
      rows.push(null);
    }
    rows.push(diff.lines[index]!);
    previous = index;
  }
  return rows;
}
