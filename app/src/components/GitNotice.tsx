import { useStore } from "../store";

/** Agents work in git worktrees: when the project is not a git repository, or has no commit yet,
 *  this says so and sets it up in one click. Nothing is shown when git is ready. */
export function GitNotice({ className = "" }: { className?: string }) {
  const projectRoot = useStore((state) => state.projectRoot);
  const gitState = useStore((state) => state.gitState);
  const setUpGit = useStore((state) => state.setUpGit);
  if (!projectRoot || gitState === null || gitState === "ready") {
    return null;
  }
  const text =
    gitState === "missing"
      ? "Git is not installed. Agents work in git worktrees: install git from git-scm.com, then open the project again."
      : gitState === "none"
        ? "This folder is not a git repository. Each agent works in its own git worktree, so agents need git."
        : "This repository has no commit yet. Agents start from the last commit, so they need one.";
  return (
    <div role="status" aria-label="Git" className={`flex flex-col gap-2 rounded-[6px] border border-signal-line/45 bg-signal-line/6 px-3 py-2.5 ${className}`}>
      <p className="text-[13px] leading-[1.6] text-soft">{text}</p>
      {gitState !== "missing" && (
        <button className="label self-start !text-[11px] !text-signal hover:underline" onClick={() => void setUpGit()}>
          {gitState === "none" ? "Set up git" : "Make the first commit"}
        </button>
      )}
    </div>
  );
}
