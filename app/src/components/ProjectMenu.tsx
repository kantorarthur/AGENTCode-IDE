import { useState } from "react";
import { chooseProject, forgetProject, recentProjects } from "../lib/project";
import { useStore } from "../store";
import { Icon } from "./icons";
import { MenuItem, MenuRule, ProjectBadge } from "./ui";
import { useBinding } from "../lib/shortcuts";

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

const samePath = (first: string, second: string) => first.replace(/[\\/]+$/, "").toLowerCase() === second.replace(/[\\/]+$/, "").toLowerCase();

/** The other recent projects, then "Open folder…": the content of the project switchers. */
export function ProjectMenuItems({ close }: { close: () => void }) {
  const openBinding = useBinding("project.open");
  const projectRoot = useStore((state) => state.projectRoot);
  const openProject = useStore((state) => state.openProject);
  const [recent, setRecent] = useState(recentProjects);
  const others = recent.filter((path) => !projectRoot || !samePath(path, projectRoot));

  return (
    <>
      {others.length > 0 && <span className="label px-4 pt-1 pb-1.5 !text-[11px] !text-faint">Recent projects</span>}
      {others.map((path) => (
        <div key={path} className="group relative flex">
          <MenuItem
            detail={path}
            onClick={() => {
              close();
              void openProject(path).catch(() => {
                forgetProject(path);
                setRecent(recentProjects());
              });
            }}
          >
            <ProjectBadge name={folderName(path)} />
            <span className="truncate font-medium">{folderName(path)}</span>
          </MenuItem>
          <button
            aria-label={`Remove ${folderName(path)} from the recent projects`}
            title="Remove from this list"
            onClick={() => {
              forgetProject(path);
              setRecent(recentProjects());
            }}
            className="absolute top-2 right-4 hidden text-faint group-hover:block hover:text-signal"
          >
            <Icon name="close" size={12} strokeWidth={2.2} />
          </button>
        </div>
      ))}
      {others.length > 0 && <MenuRule />}
      <MenuItem
        onClick={() => {
          close();
          void chooseProject();
        }}
      >
        <Icon name="folder" size={16} className="text-soft" />
        Open folder…
        <span className="ml-auto font-[family-name:var(--font-mono)] text-[12px] text-faint">{openBinding}</span>
      </MenuItem>
    </>
  );
}
