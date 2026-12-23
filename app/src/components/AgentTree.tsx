// The agent tree: the project, its agents side by side, and under each what it started, live. The
// cards are ordinary elements in columns; the lines between them are measured from where they are.
// Drag the background or scroll to move around, Ctrl+scroll to zoom, click a card for everything
// about it, drag an agent onto another one's changes to have it review them.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { agentNode, isRunning, treeReview, under, type TreeNode } from "../lib/agentTree";
import { formatUsd } from "../lib/models";
import { acceptedNotCommitted } from "../lib/pulls";
import { useHistory, useReviews, useReviewStore } from "../lib/reviews";
import { useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { AgentCard, HelperCard, nodeName, ProjectCard, ReviewCard, Ticker, toneOf, type Tone } from "./AgentCards";
import { AgentContextMenu, AgentDetails } from "./AgentDetails";
import { AgentInspector } from "./AgentInspector";
import { isBusy, openAgent, useNow } from "./agentStatus";
import { Icon } from "./icons";
import { folderName } from "./ProjectMenu";
import { MergeDialog } from "./PullRequests";
import { useBranch } from "./TopBar";

const AGENT_WIDTH = 306;
const PROJECT_WIDTH = 372;
const INSPECTOR_WIDTH = 400;
/** How far what a card started is moved in, and where its line leaves the card. */
const INDENT = 30;
const LINE_AT = 16;
const CORNER = 10;
const ZOOM = { minimum: 0.35, maximum: 1.6 };

const ROOT = "project";

interface Line {
  key: string;
  parent: string;
  path: string;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const GLIDE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/** Where a card is on the stage, whatever the zoom. */
function boxOf(card: HTMLElement): Box {
  return { x: card.offsetLeft, y: card.offsetTop, width: card.offsetWidth, height: card.offsetHeight };
}

/** From the project down to an agent. */
function lineDown(from: Box, to: Box): string {
  const start = { x: from.x + from.width / 2, y: from.y + from.height };
  const end = { x: to.x + to.width / 2, y: to.y };
  const middle = (start.y + end.y) / 2;
  const across = end.x - start.x;
  const corner = Math.min(CORNER, Math.abs(across) / 2);
  const side = Math.sign(across);
  return `M ${start.x} ${start.y} V ${middle - corner} Q ${start.x} ${middle} ${start.x + side * corner} ${middle} H ${end.x - side * corner} Q ${end.x} ${middle} ${end.x} ${middle + corner} V ${end.y}`;
}

/** From a card to one it started, below it and moved in. */
function lineIn(from: Box, to: Box): string {
  const x = from.x + LINE_AT;
  const y = to.y + Math.min(24, to.height / 2);
  return `M ${x} ${from.y + from.height} V ${y - CORNER} Q ${x} ${y} ${x + CORNER} ${y} H ${to.x}`;
}

/** Places the cards' lines and lets cards that moved glide to their new place. */
function useLines(nodes: TreeNode[], stage: React.RefObject<HTMLDivElement | null>) {
  const cards = useRef(new Map<string, HTMLElement>());
  const before = useRef(new Map<string, Box>());
  const latest = useRef(nodes);
  latest.current = nodes;
  const [lines, setLines] = useState<Line[]>([]);

  const measure = useCallback(() => {
    const boxes = new Map([...cards.current].map(([key, card]) => [key, boxOf(card)]));
    for (const [key, box] of boxes) {
      const old = before.current.get(key);
      if (old && (Math.abs(old.x - box.x) > 1 || Math.abs(old.y - box.y) > 1) && !still()) {
        cards.current.get(key)!.animate([{ transform: `translate(${old.x - box.x}px, ${old.y - box.y}px)` }, { transform: "none" }], { duration: 260, easing: GLIDE });
      }
    }
    before.current = boxes;
    const next: Line[] = [];
    const connect = (parent: string, children: TreeNode[]) => {
      const from = boxes.get(parent);
      for (const child of children) {
        const to = boxes.get(child.key);
        if (from && to) {
          next.push({ key: child.key, parent, path: parent === ROOT ? lineDown(from, to) : lineIn(from, to) });
          connect(child.key, child.children);
        }
      }
    };
    connect(ROOT, latest.current);
    setLines((lines) => (lines.length === next.length && lines.every((line, index) => line.key === next[index]!.key && line.path === next[index]!.path) ? lines : next));
  }, []);

  // A card that grows (a new step, a decision) moves the ones under it.
  const observer = useMemo(() => new ResizeObserver(() => measure()), [measure]);
  useEffect(() => () => observer.disconnect(), [observer]);
  useLayoutEffect(measure);
  useEffect(() => {
    if (stage.current) {
      observer.observe(stage.current);
    }
  }, [observer, stage]);

  const place = useCallback(
    (key: string) => (card: HTMLElement | null) => {
      const old = cards.current.get(key);
      if (old && old !== card) {
        observer.unobserve(old);
        cards.current.delete(key);
      }
      if (card) {
        cards.current.set(key, card);
        observer.observe(card);
      }
    },
    [observer],
  );
  return { lines, cards, place };
}

/** Moving around the tree. Until the user moves it, the whole of it is kept in view. */
function useCanvas(reserved: number, choice: string | null, chosen: () => HTMLElement | undefined, onBackground: () => void) {
  const viewport = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const view = useRef({ x: 0, y: 0, zoom: 1 });
  const [following, setFollowing] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [panning, setPanning] = useState(false);
  const room = useRef(reserved);
  room.current = reserved;
  const keep = useRef(chosen);
  keep.current = chosen;

  const show = useCallback((next: { x: number; y: number; zoom: number }, glide: boolean) => {
    if (!viewport.current || !stage.current) {
      return;
    }
    view.current = next;
    stage.current.style.transition = glide && !still() ? `transform 0.32s ${GLIDE}` : "none";
    stage.current.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;
    viewport.current.style.backgroundPosition = `${next.x}px ${next.y}px`;
    viewport.current.style.backgroundSize = `${24 * next.zoom}px ${24 * next.zoom}px`;
    setZoom(next.zoom);
  }, []);

  const fit = useCallback(
    (glide = true) => {
      if (!viewport.current || !stage.current) {
        return;
      }
      const width = viewport.current.clientWidth;
      const height = viewport.current.clientHeight;
      const size = { width: stage.current.offsetWidth, height: stage.current.offsetHeight };
      // Small enough to see all of it, large enough to read.
      const zoom = Math.max(0.6, Math.min(1, (width - 64) / size.width, (height - 56) / size.height));
      // Beside the inspector if there is room, else under it: only the chosen card has to be seen.
      const free = width - room.current;
      const card = room.current > 0 ? keep.current() : undefined;
      const right = card ? (card.offsetLeft + card.offsetWidth) * zoom : 0;
      const x = size.width * zoom <= free - 40 ? (free - size.width * zoom) / 2 : Math.max(32, (width - size.width * zoom) / 2);
      show({ x: Math.min(x, card ? free - 24 - right : x), y: Math.max(28, Math.min(64, (height - size.height * zoom) / 3)), zoom }, glide);
    },
    [show],
  );

  const zoomTo = useCallback(
    (wanted: number, at?: { x: number; y: number }, glide = false) => {
      if (!viewport.current) {
        return;
      }
      const { x, y, zoom } = view.current;
      const next = Math.min(ZOOM.maximum, Math.max(ZOOM.minimum, wanted));
      const point = at ?? { x: (viewport.current.clientWidth - room.current) / 2, y: viewport.current.clientHeight / 2 };
      setFollowing(false);
      show({ x: point.x - ((point.x - x) * next) / zoom, y: point.y - ((point.y - y) * next) / zoom, zoom: next }, glide);
    },
    [show],
  );

  /** Moves a card into view, if it is not. */
  const reveal = useCallback(
    (card: HTMLElement | undefined, centre = false) => {
      if (!card || !viewport.current) {
        return;
      }
      const { x, y, zoom } = view.current;
      const box = boxOf(card);
      const left = x + box.x * zoom;
      const top = y + box.y * zoom;
      const width = viewport.current.clientWidth - room.current;
      const height = viewport.current.clientHeight;
      const shift = (start: number, size: number, space: number) => (centre ? (space - size) / 2 - start : start < 20 ? 20 - start : start + size > space - 20 ? Math.max(20 - start, space - 20 - start - size) : 0);
      const move = { x: shift(left, box.width * zoom, width), y: shift(top, box.height * zoom, height) };
      if (Math.abs(move.x) > 1 || Math.abs(move.y) > 1) {
        setFollowing(false);
        show({ x: x + move.x, y: y + move.y, zoom }, true);
      }
    },
    [show],
  );

  useLayoutEffect(() => fit(false), [fit]);
  useEffect(() => {
    if (!following || !viewport.current || !stage.current) {
      return;
    }
    fit();
    const observer = new ResizeObserver(() => fit());
    observer.observe(viewport.current);
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [following, fit, reserved, choice]);

  // Not React's onWheel: that one cannot keep the page from zooming.
  useEffect(() => {
    const element = viewport.current;
    if (!element) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      // A list inside a card scrolls by itself.
      if (!event.ctrlKey && !event.metaKey && (event.target as Element).closest(".overflow-y-auto")) {
        return;
      }
      event.preventDefault();
      const step = event.deltaMode === 1 ? 18 : 1;
      if (event.ctrlKey || event.metaKey) {
        const frame = element.getBoundingClientRect();
        zoomTo(view.current.zoom * Math.exp(-event.deltaY * step * 0.0022), { x: event.clientX - frame.left, y: event.clientY - frame.top });
      } else {
        setFollowing(false);
        const { x, y, zoom } = view.current;
        const sideways = event.shiftKey && event.deltaX === 0;
        show({ x: x - (sideways ? event.deltaY : event.deltaX) * step, y: y - (sideways ? 0 : event.deltaY) * step, zoom }, false);
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [show, zoomTo]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // The left button on the background, or the middle one anywhere.
    if (event.button !== 1 && (event.button !== 0 || (event.target as Element).closest("[data-card]"))) {
      return;
    }
    event.preventDefault();
    const element = event.currentTarget;
    const start = { x: event.clientX, y: event.clientY, view: view.current };
    let moved = false;
    element.setPointerCapture(event.pointerId);
    setPanning(true);
    const onMove = (move: globalThis.PointerEvent) => {
      if (!moved && Math.hypot(move.clientX - start.x, move.clientY - start.y) < 4) {
        return;
      }
      moved = true;
      setFollowing(false);
      show({ ...start.view, x: start.view.x + move.clientX - start.x, y: start.view.y + move.clientY - start.y }, false);
    };
    const onEnd = () => {
      setPanning(false);
      if (!moved && event.button === 0) {
        onBackground();
      }
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onEnd);
      element.removeEventListener("pointercancel", onEnd);
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onEnd);
    element.addEventListener("pointercancel", onEnd);
  };

  return { viewport, stage, zoom, following, panning, onPointerDown, zoomTo, reveal, follow: () => (following ? fit() : setFollowing(true)) };
}

const LINE_COLOUR: Record<Tone, string> = { live: "var(--color-rule-strong)", ok: "var(--color-rule-strong)", warn: "var(--color-warn)", fail: "var(--color-signal)", quiet: "var(--color-rule-strong)" };
const LINE_ORDER: Tone[] = ["quiet", "ok", "warn", "fail", "live"];
const RING: Record<Tone, string> = { live: "border-rule-strong", ok: "border-rule", warn: "border-warn/60", fail: "border-signal/60", quiet: "border-rule" };

/** Which agents and helpers are lit; the others are dimmed, so the tree keeps its shape. */
type Spotlight = "working" | "waiting" | "failed";

function lit(node: TreeNode, spotlight: Spotlight): boolean {
  const { tone } = toneOf(node);
  return spotlight === "working" ? tone === "live" : spotlight === "failed" ? tone === "fail" : tone === "warn" || (node.kind === "agent" && tone === "ok");
}

export function AgentTree() {
  const tabs = useStore((state) => state.tabs);
  const projectRoot = useStore((state) => state.projectRoot);
  const reviews = useReviewStore((state) => state.reviews);
  const reviewing = useReviewStore((state) => state.running);
  const failures = useReviewStore((state) => state.failures);
  const folded = useUiStore((state) => state.foldedAgents);
  const setFolded = useUiStore((state) => state.setAgentFolded);
  const setAgentTree = useUiStore((state) => state.setAgentTree);
  const [selected, setSelected] = useState<string | null>(null);
  const [focused, setFocused] = useState<string>(ROOT);
  const [spotlight, setSpotlight] = useState<Spotlight | null>(null);
  const [menu, setMenu] = useState<{ tabId: string; at: { x: number; y: number } } | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [mergingId, setMergingId] = useState<string | null>(null);
  const history = useHistory();
  const branch = useBranch(projectRoot);
  const { drag, dragged, start: startDrag } = useReviewDrag();
  useReviews();

  const nodes = useMemo(() => tabs.map((tab) => agentNode(tab, treeReview(tab, { reviews, running: reviewing, failures }), acceptedNotCommitted(tab.id, history))), [tabs, reviews, reviewing, failures, history]);
  const all = useMemo(() => nodes.flatMap((node) => [node, ...under(node)]), [nodes]);
  const chosen = all.find((node) => node.key === selected);
  const canvas = useCanvas(chosen ? INSPECTOR_WIDTH + 12 : 0, selected, () => cards.current.get(selected ?? ""), () => {
    setSelected(null);
    setSpotlight(null);
  });
  const { lines, cards, place } = useLines(nodes, canvas.stage);
  const now = useNow(all.some(isRunning));

  const helpers = all.filter((node) => node.kind === "helper").length;
  const cost = tabs.reduce((sum, tab) => sum + (tab.costUsd ?? 0), 0);
  const byKey = new Map(all.map((node) => [node.key, node]));

  useEffect(() => {
    if (selected && !canvas.following) {
      canvas.reveal(cards.current.get(selected));
    }
    // Only when another card is chosen, not when the tree is moved.
  }, [selected]);

  // What a click on a count lights up, one after another.
  const spot = (kind: Spotlight) => {
    if (spotlight === kind) {
      setSpotlight(null);
      return;
    }
    setSpotlight(kind);
    canvas.reveal(cards.current.get(all.find((node) => lit(node, kind) && cards.current.has(node.key))?.key ?? ""), !canvas.following);
  };

  // A double click opens the chat. The first click can move the card or put the inspector over it, so
  // the second one is known by where the pointer is, not by what is under it.
  const clicked = useRef<{ tabId: string; at: number; x: number; y: number } | null>(null);
  const onSecondClick = (event: PointerEvent<HTMLElement>) => {
    const first = clicked.current;
    clicked.current = null;
    if (first && event.button === 0 && event.timeStamp - first.at < 400 && Math.hypot(event.clientX - first.x, event.clientY - first.y) < 6) {
      event.preventDefault();
      event.stopPropagation();
      openAgent(first.tabId);
    }
  };

  const focusCard = (key: string | undefined) => {
    const card = key ? cards.current.get(key) : undefined;
    card?.focus({ preventScroll: true });
    canvas.reveal(card);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // React also brings here the keys of dialogs opened from the tree.
    if (!event.currentTarget.contains(event.target as Node)) {
      return;
    }
    const key = (event.target as HTMLElement).dataset.card;
    if (event.key === "Escape" && selected) {
      setSelected(null);
      focusCard(selected);
    } else if (event.key === "+" || event.key === "=") {
      canvas.zoomTo(1.25 * canvas.zoom, undefined, true);
    } else if (event.key === "-") {
      canvas.zoomTo(canvas.zoom / 1.25, undefined, true);
    } else if (event.key === "0") {
      canvas.follow();
    } else if (!key) {
      return;
    } else if (event.key.startsWith("Arrow")) {
      focusCard(nearest(key, event.key, cards.current));
    } else if (event.key === "Enter" && key !== ROOT) {
      setSelected(key);
    } else if (event.key === " " && byKey.get(key)?.children.length) {
      setFolded(key, !folded.includes(key));
    } else if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && byKey.get(key)?.kind === "agent") {
      const box = cards.current.get(key)!.getBoundingClientRect();
      setMenu({ tabId: key, at: { x: box.left + 24, y: box.top + 52 } });
    } else {
      return;
    }
    event.preventDefault();
  };

  const dimmed = (node: TreeNode) => (drag ? node.kind !== "agent" || (node.tab.id !== drag.reviewer.id && !canBeReviewed(node.tab, drag.reviewer)) : spotlight !== null && !lit(node, spotlight));

  const card = (node: TreeNode, level: number): ReactNode => {
    const { word, tone } = toneOf(node);
    const open = !folded.includes(node.key);
    const inside = open ? [] : under(node);
    const target = drag !== null && node.kind === "agent" && canBeReviewed(node.tab, drag.reviewer);
    const dim = dimmed(node);
    const quiet = node.kind === "helper" && tone === "quiet";
    return (
      <div key={node.key} className="flex flex-col">
        <div
          ref={place(node.key)}
          data-card={node.key}
          role="treeitem"
          aria-label={`${nodeName(node)}, ${word.toLowerCase()}`}
          aria-level={level}
          aria-selected={node.key === selected}
          aria-expanded={node.children.length > 0 ? open : undefined}
          tabIndex={node.key === focused ? 0 : -1}
          onFocus={(event) => event.target === event.currentTarget && setFocused(node.key)}
          onPointerDown={(event) => {
            dragged.current = false;
            if (node.kind === "agent") {
              startDrag(event, node.tab);
            }
          }}
          onClick={(event) => {
            if (!dragged.current) {
              setSelected(node.key === selected ? null : node.key);
              clicked.current = { tabId: node.tab.id, at: event.timeStamp, x: event.clientX, y: event.clientY };
            }
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            if (node.kind === "agent") {
              setMenu({ tabId: node.tab.id, at: { x: event.clientX, y: event.clientY } });
            }
          }}
          className={`tree-card relative cursor-pointer rounded-[10px] border bg-raised transition-[border-color,box-shadow] duration-200 hover:border-rule-strong hover:shadow-[0_6px_22px_rgba(0,0,0,0.16)] ${
            target ? (drag.over?.id === node.tab.id ? "!border-ok shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-ok)_35%,transparent)]" : "!border-ok border-dashed") : node.key === selected ? "!border-signal-line shadow-[0_0_0_1px_var(--color-signal-line)]" : RING[tone]
          } ${dim ? "!border-rule !shadow-none [&>*]:opacity-25" : quiet ? "[&>*]:opacity-60" : ""} [&>*]:transition-opacity [&>*]:duration-200`}
          data-dimmed={dim || undefined}
        >
          {node.kind === "agent" ? <AgentCard node={node} now={now} onMerge={() => setMergingId(node.tab.id)} /> : node.kind === "helper" ? <HelperCard node={node} helper={node.helper} now={now} /> : <ReviewCard node={node} review={node.review} />}
          {node.children.length > 0 && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`${open ? "Hide" : "Show"} ${under(node).length} under ${nodeName(node)}`}
              onClick={(event) => {
                event.stopPropagation();
                setFolded(node.key, open);
              }}
              className="absolute -bottom-[11px] flex h-[22px] items-center gap-1 rounded-full border border-rule-strong/70 bg-raised pr-2 pl-1.5 font-[family-name:var(--font-mono)] text-[12px] text-soft transition hover:border-ink hover:text-ink"
              style={{ left: LINE_AT - 11 }}
            >
              <Icon name={open ? "caret" : "chevronRight"} size={11} strokeWidth={2.4} />
              {under(node).length}
              {inside.some(isRunning) && <span className="spinner !h-[10px] !w-[10px] !border-[1.5px]" />}
              {inside.some((hidden) => toneOf(hidden).tone === "fail") && <Icon name="close" size={11} strokeWidth={2.4} className="text-signal" />}
            </button>
          )}
        </div>
        {open && node.children.length > 0 && (
          <div role="group" className="flex flex-col gap-2.5 pt-[22px]" style={{ paddingLeft: INDENT }}>
            {node.children.map((child) => card(child, level + 1))}
          </div>
        )}
      </div>
    );
  };

  // Lines share their way out of a card: the ones that matter are drawn over the others.
  const drawn = lines
    .flatMap((line) => {
      const node = byKey.get(line.key);
      return node ? [{ line, node, tone: toneOf(node).tone }] : [];
    })
    .sort((first, second) => LINE_ORDER.indexOf(first.tone) - LINE_ORDER.indexOf(second.tone));
  const menuTab = tabs.find((tab) => tab.id === menu?.tabId);
  const detailsTab = tabs.find((tab) => tab.id === detailsId);
  const mergingTab = tabs.find((tab) => tab.id === mergingId);
  const counts = (["working", "waiting", "failed"] as const).map((kind) => ({ kind, count: all.filter((node) => lit(node, kind)).length }));
  const words = { working: "working", waiting: "need you", failed: "failed" };

  return (
    <main aria-label="Agent tree" className="pane min-w-0 flex-1" onKeyDown={onKeyDown} onPointerDownCapture={onSecondClick}>
      <div className="flex h-[50px] shrink-0 items-center gap-2 border-b border-rule pr-2 pl-4 whitespace-nowrap">
        <h1 className="mr-2 text-[15.5px] font-[650]">Agent tree</h1>
        {counts.map(({ kind, count }) => (
          <button
            key={kind}
            aria-pressed={spotlight === kind}
            disabled={count === 0 && spotlight !== kind}
            title={spotlight === kind ? "Show all of them again" : "Show which"}
            onClick={() => spot(kind)}
            className={`flex h-[30px] items-center gap-2 rounded-full border px-3 text-[13.5px] transition disabled:opacity-45 ${spotlight === kind ? "border-ink bg-sunk text-ink" : "border-rule text-soft hover:enabled:border-ink hover:enabled:text-ink"}`}
          >
            {kind === "working" ? (
              <span className={count > 0 ? "tree-pulse" : "h-2 w-2 rounded-full bg-rule-strong"} />
            ) : (
              <Icon name={kind === "waiting" ? "warn" : "close"} size={13} strokeWidth={2.2} className={count === 0 ? "text-faint" : kind === "waiting" ? "text-warn" : "text-signal"} />
            )}
            <span className="font-[family-name:var(--font-mono)] text-[13px] font-medium">{count}</span>
            {words[kind]}
          </button>
        ))}
        <span role="status" className="sr-only">
          {counts.map(({ kind, count }) => `${count} ${words[kind]}`).join(", ")}
        </span>
        <span className="flex-1" />
        <span className="mr-2 text-[13.5px] text-muted">
          Total <span className="readout ml-1 text-[14px] font-medium">{<Ticker value={cost} format={formatUsd} />}</span>
        </span>
        <span className="vertical-rule" />
        <button aria-label="Zoom out" title="Zoom out (-)" className="icon-button" onClick={() => canvas.zoomTo(canvas.zoom / 1.25, undefined, true)}>
          <Icon name="minus" size={15} />
        </button>
        <button title="Back to 100%" className="w-[46px] font-[family-name:var(--font-mono)] text-[13px] text-muted hover:text-ink" onClick={() => canvas.zoomTo(1, undefined, true)}>
          {Math.round(canvas.zoom * 100)}%
        </button>
        <button aria-label="Zoom in" title="Zoom in (+)" className="icon-button" onClick={() => canvas.zoomTo(canvas.zoom * 1.25, undefined, true)}>
          <Icon name="plus" size={15} />
        </button>
        <button aria-label="Fit the tree in the window" aria-pressed={canvas.following} title="Keep the whole tree in view (0)" className="icon-button" onClick={canvas.follow}>
          <Icon name="fit" size={16} />
        </button>
        <span className="vertical-rule" />
        <button aria-label="Back to the editor" title="Back to the editor" className="icon-button" onClick={() => setAgentTree(false)}>
          <Icon name="close" size={16} />
        </button>
      </div>

      <div className="relative min-h-0 flex-1 bg-paper">
        <div
          ref={canvas.viewport}
          role="tree"
          aria-label="Agents and what they started"
          onPointerDown={canvas.onPointerDown}
          className={`tree-dots absolute inset-0 overflow-clip select-none ${canvas.panning ? "cursor-grabbing" : "cursor-grab"}`}
        >
          <div ref={canvas.stage} className="absolute top-0 left-0 flex w-max flex-col items-center" style={{ transformOrigin: "0 0" }}>
            <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
              {drawn.map(({ line, node, tone }) => {
                return (
                  <g key={line.key} style={{ opacity: dimmed(node) ? 0.25 : 1, transition: "opacity 0.2s" }}>
                    <path d={line.path} pathLength={1} className="tree-line tree-line-new" style={{ stroke: LINE_COLOUR[tone] }} />
                    {tone === "live" && <path d={line.path} className="tree-line tree-line-flow" />}
                  </g>
                );
              })}
            </svg>
            <div
              ref={place(ROOT)}
              data-card={ROOT}
              role="treeitem"
              aria-level={1}
              aria-label={projectRoot ? folderName(projectRoot) : "Project"}
              aria-selected={false}
              tabIndex={focused === ROOT || !all.some((node) => node.key === focused) ? 0 : -1}
              onFocus={(event) => event.target === event.currentTarget && setFocused(ROOT)}
              className="tree-card relative rounded-[10px] border border-rule-strong bg-raised"
              style={{ width: PROJECT_WIDTH }}
            >
              <ProjectCard name={projectRoot ? folderName(projectRoot) : ""} branch={branch} agents={tabs.length} helpers={helpers} />
            </div>
            <div role="group" className="flex items-start gap-7 pt-[56px]">
              {nodes.map((node) => (
                <div key={node.key} style={{ width: AGENT_WIDTH }}>
                  {card(node, 2)}
                </div>
              ))}
            </div>
            {nodes.length === 0 && <p className="max-w-[420px] text-center text-[14.5px] leading-[1.6] text-muted">No agents yet. Deploy one and give it a task: it appears here, with everything it starts to get it done.</p>}
          </div>
        </div>
        {chosen && <AgentInspector key={chosen.key} node={chosen} now={now} width={INSPECTOR_WIDTH} onClose={() => setSelected(null)} onSelect={setSelected} onMenu={(at) => setMenu({ tabId: chosen.tab.id, at })} onMerge={() => setMergingId(chosen.tab.id)} />}
      </div>
      {drag && <DragLabel drag={drag} possible={tabs.some((tab) => canBeReviewed(tab, drag.reviewer))} />}
      {menu && menuTab && <AgentContextMenu tab={menuTab} at={menu.at} onDetails={() => setDetailsId(menuTab.id)} onClose={() => setMenu(null)} />}
      {mergingTab && <MergeDialog key={mergingTab.id} tab={mergingTab} onClose={() => setMergingId(null)} />}
      {detailsTab && <AgentDetails tab={detailsTab} onClose={() => setDetailsId(null)} />}
    </main>
  );
}

/** An agent dragged onto another one's changes reviews them. `over` is the agent it would review now. */
interface Drag {
  reviewer: AgentTab;
  at: { x: number; y: number };
  over: AgentTab | null;
}

const canBeReviewed = (tab: AgentTab, reviewer: AgentTab) => tab.id !== reviewer.id && tab.changes.length > 0 && !isBusy(tab) && !useReviewStore.getState().running[tab.id];

function useReviewDrag() {
  const [drag, setDrag] = useState<Drag | null>(null);
  // The click that ends a drag does not select the card.
  const dragged = useRef(false);
  const start = (event: PointerEvent<HTMLElement>, reviewer: AgentTab) => {
    if (event.button !== 0 || (event.target as Element).closest("button, input, ul")) {
      return;
    }
    const from = { x: event.clientX, y: event.clientY };
    let over: AgentTab | null = null;
    const onMove = (move: globalThis.PointerEvent) => {
      if (!dragged.current && Math.hypot(move.clientX - from.x, move.clientY - from.y) < 7) {
        return;
      }
      dragged.current = true;
      const key = document.elementFromPoint(move.clientX, move.clientY)?.closest<HTMLElement>("[data-card]")?.dataset.card?.split("/")[0];
      over = useStore.getState().tabs.find((tab) => tab.id === key && canBeReviewed(tab, reviewer)) ?? null;
      setDrag({ reviewer, at: { x: move.clientX, y: move.clientY }, over });
    };
    const end = () => {
      setDrag(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", onKey, true);
    };
    const onUp = () => {
      end();
      if (over) {
        useUiStore.getState().setAgentFolded(over.id, false);
        void useReviewStore.getState().request(over.id, { kind: "agent", tabId: reviewer.id });
      }
    };
    const onKey = (key: globalThis.KeyboardEvent) => {
      if (key.key === "Escape") {
        key.stopPropagation();
        end();
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", onKey, true);
  };
  return { drag, dragged, start };
}

function DragLabel({ drag, possible }: { drag: Drag; possible: boolean }) {
  return createPortal(
    <div className="pointer-events-none fixed z-[90] flex items-center gap-2 rounded-full border border-ink bg-raised py-1.5 pr-3.5 pl-2.5 text-[13.5px] font-medium text-ink shadow-[0_10px_30px_rgba(0,0,0,0.3)]" style={{ left: drag.at.x + 14, top: drag.at.y + 14 }}>
      <Icon name="search" size={15} className={drag.over ? "text-ok" : "text-faint"} />
      {drag.over ? `${drag.reviewer.name} reviews ${drag.over.name}'s changes` : possible ? `Drop ${drag.reviewer.name} on an agent with changes to review them` : "No other agent has changes to review"}
    </div>,
    document.body,
  );
}

/** The card an arrow key goes to: the closest one on that side. */
function nearest(from: string, arrow: string, cards: Map<string, HTMLElement>): string | undefined {
  const start = cards.get(from);
  if (!start) {
    return undefined;
  }
  const here = boxOf(start);
  const down = arrow === "ArrowDown" || arrow === "ArrowUp";
  const forward = arrow === "ArrowDown" || arrow === "ArrowRight" ? 1 : -1;
  let best: { key: string; distance: number } | undefined;
  for (const [key, card] of cards) {
    const box = boxOf(card);
    const along = (down ? box.y - here.y : box.x - here.x) * forward;
    const across = Math.abs(down ? box.x + box.width / 2 - here.x - here.width / 2 : box.y - here.y);
    // Beside means beside: not the card below that is only moved in a little.
    if (key === from || along <= (down ? 1 : INDENT * 4)) {
      continue;
    }
    const distance = along + across * 2;
    if (!best || distance < best.distance) {
      best = { key, distance };
    }
  }
  return best?.key;
}
