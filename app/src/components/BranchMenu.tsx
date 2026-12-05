import { useEffect, useState } from "react";
import { api, errorText, type GitBranch } from "../lib/api";
import { useStore } from "../store";
import { Icon } from "./icons";
import { Dropdown, MenuRule } from "./ui";

const chip = "flex h-8 shrink-0 items-center gap-2 rounded-[6px] px-2.5 text-[14.5px] whitespace-nowrap text-ink transition hover:bg-raised";

function BranchRow({ branch, busy, onPick }: { branch: GitBranch; busy: boolean; onPick: () => void }) {
  const sync = [branch.ahead > 0 ? `↑${branch.ahead}` : "", branch.behind > 0 ? `↓${branch.behind}` : ""].filter(Boolean).join(" ");
  return (
    <button
      role="menuitemradio"
      aria-checked={branch.current}
      disabled={busy || branch.current}
      onClick={onPick}
      title={branch.remote ? `Make a local branch that follows ${branch.name}` : undefined}
      className="mx-1.5 flex flex-col items-start gap-0.5 rounded-[5px] px-3 py-1.5 text-left transition hover:bg-sunk disabled:cursor-default disabled:hover:bg-transparent"
    >
      <span className="flex w-full items-center gap-2 text-[14px] text-ink">
        <span className="inline-flex w-4 shrink-0 justify-center text-ok">{branch.current && <Icon name="check" size={14} strokeWidth={2.2} />}</span>
        <span className="min-w-0 truncate font-[family-name:var(--font-mono)] text-[13.5px]">{branch.name}</span>
        <span className="flex-1" />
        {sync && <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-faint" title={`${branch.ahead} to push, ${branch.behind} to pull`}>{sync}</span>}
      </span>
      <span className="w-full truncate pl-6 text-[12.5px] text-faint">
        {branch.subject} · {branch.when}
      </span>
    </button>
  );
}

function BranchList({ projectRoot, close }: { projectRoot: string; close: () => void }) {
  const switchBranch = useStore((state) => state.switchBranch);
  const setNotice = useStore((state) => state.setNotice);
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    api
      .gitBranches(projectRoot)
      .then((list) => current && setBranches(list))
      .catch((problem) => current && setError(errorText(problem)));
    return () => {
      current = false;
    };
  }, [projectRoot]);

  const pick = async (name: string, create: boolean) => {
    setBusy(true);
    setError("");
    try {
      const now = await switchBranch(name, create);
      setNotice(create ? `Made the branch ${now} and switched to it.` : `Switched to ${now}.`);
      close();
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  };

  const filter = text.trim().toLowerCase();
  const shown = (branches ?? []).filter((branch) => branch.name.toLowerCase().includes(filter));
  const local = shown.filter((branch) => !branch.remote);
  const remote = shown.filter((branch) => branch.remote);
  const current = branches?.find((branch) => branch.current)?.name;
  const exists = (branches ?? []).some((branch) => branch.name === text.trim());
  return (
    <>
      <form
        className="mx-3 mb-1.5 flex items-center gap-2 rounded-[5px] border border-rule px-2.5 focus-within:border-ink"
        onSubmit={(event) => {
          event.preventDefault();
          const exact = shown.find((branch) => branch.name === text.trim()) ?? (shown.length === 1 ? shown[0] : undefined);
          if (exact && !exact.current) {
            void pick(exact.name, false);
          } else if (!exact && text.trim()) {
            void pick(text.trim(), true);
          }
        }}
      >
        <Icon name="search" size={14} className="text-faint" />
        <input
          autoFocus
          aria-label="Find or create a branch"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Find a branch, or name a new one"
          className="own-focus h-8 min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-faint"
        />
      </form>
      {error && (
        <p role="alert" className="mx-3 my-1 text-[13px] leading-relaxed text-signal">
          {error}
        </p>
      )}
      {branches === null && !error && <p className="px-4 py-2 text-[13.5px] text-faint">Reading the branches…</p>}
      {local.map((branch) => (
        <BranchRow key={branch.name} branch={branch} busy={busy} onPick={() => void pick(branch.name, false)} />
      ))}
      {remote.length > 0 && (
        <>
          <MenuRule />
          <p className="label px-4 pt-1 pb-1 !text-[10.5px] !text-faint">Only on the remote</p>
          {remote.map((branch) => (
            <BranchRow key={branch.name} branch={branch} busy={busy} onPick={() => void pick(branch.name, false)} />
          ))}
        </>
      )}
      {text.trim() && !exists && (
        <>
          <MenuRule />
          <button
            role="menuitem"
            disabled={busy}
            onClick={() => void pick(text.trim(), true)}
            className="mx-1.5 flex items-center gap-2 rounded-[5px] px-3 py-2 text-left text-[14px] text-ink transition hover:bg-sunk disabled:opacity-40"
          >
            <Icon name="plus" size={14} />
            <span>
              New branch <span className="font-[family-name:var(--font-mono)] text-[13.5px]">{text.trim()}</span>
              {current && <span className="text-faint"> from {current}</span>}
            </span>
          </button>
        </>
      )}
      {branches !== null && shown.length === 0 && !text.trim() && <p className="px-4 py-2 text-[13.5px] text-faint">No branches.</p>}
    </>
  );
}

/** The branch the project is on; click to switch to another or make a new one. */
export function BranchMenu({ projectRoot, branch }: { projectRoot: string; branch: string }) {
  return (
    <Dropdown
      width={420}
      trigger={({ open, toggle }) => (
        <button className={`${chip} ${open ? "bg-raised" : ""}`} onClick={toggle} title={`git branch: ${branch}\nSwitch branch`} aria-haspopup="menu" aria-expanded={open}>
          <Icon name="branch" size={16} />
          <span className="max-w-48 truncate">{branch}</span>
          <Icon name="caret" size={11} strokeWidth={2} className="text-faint" />
        </button>
      )}
    >
      {(close) => <BranchList projectRoot={projectRoot} close={close} />}
    </Dropdown>
  );
}
