import { useEffect, useState } from "react";
import * as monaco from "monaco-editor";
import { useStore } from "../store";
import { useRunStore } from "../runStore";
import { activeEditor, useUiStore } from "../uiStore";
import { Icon, type IconName } from "./icons";

function RailButton({ icon, label, pressed, onClick, disabled = false, badge, edge = "left" }: { icon: IconName; label: string; pressed?: boolean; onClick: () => void; disabled?: boolean; badge?: string | number | null; edge?: "left" | "right" }) {
  return (
    <button
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`icon-button relative !h-9 !w-9 ${pressed ? (edge === "left" ? "shadow-[inset_2px_0_var(--color-signal-line)]" : "shadow-[inset_-2px_0_var(--color-signal-line)]") : ""}`}
    >
      <Icon name={icon} size={19} />
      {badge != null && badge !== 0 && (
        <span className="absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-signal-line px-1 font-[family-name:var(--font-mono)] text-[10px] leading-none font-bold text-paper">
          {badge}
        </span>
      )}
    </button>
  );
}

/** Errors and warnings Monaco knows of, from the language servers and the last build. */
export function useProblemCounts(): { errors: number; warnings: number } {
  const [counts, setCounts] = useState({ errors: 0, warnings: 0 });
  useEffect(() => {
    const count = () => {
      const markers = monaco.editor.getModelMarkers({});
      setCounts({
        errors: markers.filter((marker) => marker.severity === monaco.MarkerSeverity.Error).length,
        warnings: markers.filter((marker) => marker.severity === monaco.MarkerSeverity.Warning).length,
      });
    };
    count();
    const subscription = monaco.editor.onDidChangeMarkers(count);
    return () => subscription.dispose();
  }, []);
  return counts;
}

/** Left edge of the window: the panels and tools on the project side. */
export function LeftRail() {
  const projectRoot = useStore((state) => state.projectRoot);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const projectOpen = useUiStore((state) => state.layout.projectOpen);
  const setLayout = useUiStore((state) => state.setLayout);
  const filterOpen = useUiStore((state) => state.filterOpen);
  const setFilterOpen = useUiStore((state) => state.setFilterOpen);
  const changedOnly = useUiStore((state) => state.changedOnly);
  const setChangedOnly = useUiStore((state) => state.setChangedOnly);
  const setQuickOpen = useUiStore((state) => state.setQuickOpen);
  const setNewSkillOpen = useUiStore((state) => state.setNewSkillOpen);
  const outputOpen = useRunStore((state) => state.outputOpen);
  const runProblems = useRunStore((state) => state.diagnostics.filter((diagnostic) => diagnostic.level === "error").length);
  const { errors } = useProblemCounts();

  return (
    <nav aria-label="Tools" className="flex w-[46px] shrink-0 flex-col items-center gap-1 pt-1.5 pb-2">
      <RailButton icon="folders" label={projectOpen ? "Hide the project panel" : "Show the project panel"} pressed={projectOpen} onClick={() => setLayout({ projectOpen: !projectOpen })} />
      <RailButton icon="file" label="Go to file (Ctrl+P)" disabled={!projectRoot} onClick={() => setQuickOpen(true)} />
      <RailButton icon="changes" label="Only the files the selected agent changed" pressed={changedOnly} disabled={!projectRoot} onClick={() => setChangedOnly(!changedOnly)} />
      <RailButton icon="search" label="Filter the project's files" pressed={filterOpen} disabled={!projectRoot} onClick={() => setFilterOpen(!filterOpen)} />
      <RailButton icon="fileLines" label="Add a skill" onClick={() => setNewSkillOpen(true)} />
      <div className="flex-1" />
      <RailButton icon="terminal" label={outputOpen ? "Hide the output panel" : "Show the output panel"} pressed={outputOpen} onClick={() => useRunStore.getState().setOutputOpen(!outputOpen)} />
      <RailButton icon="problems" label="Problems: build errors in the output panel" badge={Math.max(errors, runProblems) || null} onClick={() => useRunStore.getState().setOutputOpen(true)} />
      <RailButton icon="code" label="Language profiles (Settings)" onClick={() => setSettingsOpen(true)} />
    </nav>
  );
}

/** Right edge of the window: notifications, the selected agent's diff and the file outline. */
export function RightRail() {
  const tabs = useStore((state) => state.tabs);
  const activeTabId = useStore((state) => state.activeTabId);
  const activeFilePath = useStore((state) => state.activeFilePath);
  const agentsOpen = useUiStore((state) => state.layout.agentsOpen);
  const setLayout = useUiStore((state) => state.setLayout);
  const setDiffView = useUiStore((state) => state.setDiffView);
  const selectTab = useStore((state) => state.selectTab);
  const active = tabs.find((tab) => tab.id === activeTabId) ?? null;

  return (
    <nav aria-label="Panels" className="flex w-[46px] shrink-0 flex-col items-center gap-1 pt-1.5 pb-2">
      <RailButton icon="panelRight" edge="right" label={agentsOpen ? "Hide the agents panel" : "Show the agents panel"} pressed={agentsOpen} onClick={() => setLayout({ agentsOpen: !agentsOpen })} />
      <Notifications />
      <RailButton
        icon="diff"
        label={active ? `Diff of ${active.name}'s changes` : "Diff of the selected agent's changes"}
        disabled={!active || active.changes.length === 0}
        onClick={() => {
          if (active) {
            if (activeFilePath || useStore.getState().closedTabIds.includes(active.id)) {
              selectTab(active.id);
            }
            setDiffView({ tabId: active.id, path: null });
          }
        }}
      />
      <RailButton
        icon="outline"
        label="Outline of the open file"
        disabled={!activeFilePath}
        onClick={() => {
          activeEditor.current?.focus();
          activeEditor.current?.trigger("rail", "editor.action.quickOutline", {});
        }}
      />
    </nav>
  );
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The bell: the notices and errors of this session, newest first. */
function Notifications() {
  const notices = useUiStore((state) => state.notices);
  const unread = useUiStore((state) => state.unreadNotices);
  const markRead = useUiStore((state) => state.markNoticesRead);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    markRead();
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, markRead, notices.length]);

  return (
    <div className="relative">
      <RailButton icon="bell" edge="right" label="Notifications" pressed={open} badge={unread > 0 ? unread : null} onClick={() => setOpen(!open)} />
      {open && (
        <>
          <div className="fixed inset-0 z-[140]" onPointerDown={() => setOpen(false)} />
          <div role="dialog" aria-label="Notifications" className="absolute top-0 right-full z-[150] mr-2 flex max-h-[70vh] w-[380px] flex-col overflow-hidden rounded-[8px] border border-rule bg-raised shadow-[0_12px_40px_rgba(0,0,0,0.22)]">
            <div className="flex items-center justify-between border-b border-rule px-4 py-3">
              <span className="text-[15px] font-semibold">Notifications</span>
              <span className="text-[12.5px] text-faint">This session</span>
            </div>
            <div className="overflow-y-auto py-1">
              {notices.length === 0 && <p className="px-4 py-3 text-[14px] text-muted">Nothing yet. Notices and errors of this session appear here.</p>}
              {notices.map((notice, index) => (
                <div key={index} className="flex gap-3 px-4 py-2.5">
                  <Icon name={notice.kind === "error" ? "warn" : "check"} size={15} className={`mt-0.5 ${notice.kind === "error" ? "text-signal" : "text-ok"}`} />
                  <span className="flex-1 text-[13.5px] leading-[1.55] text-soft">{notice.text}</span>
                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-faint">{timeOf(notice.at)}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
