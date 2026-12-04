import { chooseProject } from "../lib/project";
import { useStore } from "../store";
import { OutlineButton, PrimaryButton, SectionLabel } from "./ui";

// The usual steps of a language profile, top to bottom. Each profile defines its own.
const STAGES = [
  { name: "Benchmark", detail: "vs HEAD" },
  { name: "Lint", detail: "changed files" },
  { name: "Checks", detail: "types, sanitizers" },
  { name: "Tests", detail: "any test runner" },
  { name: "Build", detail: "warnings on" },
];

// Struts of the drawing, top to bottom: [x1, y1, x2, y2]. Each one stands for a verification stage.
const STRUTS: [number, number, number, number][] = [
  [232, 150, 402, 78],
  [212, 340, 334, 178],
  [218, 468, 384, 368],
  [206, 590, 386, 512],
  [216, 708, 394, 640],
];

const displayText = { fontFamily: "var(--font-display)", fontStretch: "75%" } as const;

/** A tensegrity-style column: black struts are the pipeline stages, red cables hold them in balance. */
function PipelineDiagram() {
  const cables: [number, number, number, number][] = [];
  for (let index = 0; index + 1 < STRUTS.length; ++index) {
    const [ax, ay, bx, by] = STRUTS[index]!;
    const [cx, cy, dx, dy] = STRUTS[index + 1]!;
    cables.push([bx, by, cx, cy], [ax, ay, dx, dy]);
  }
  const verticals: [number, number, number, number][] = [];
  for (let index = 0; index + 1 < STRUTS.length; ++index) {
    const [ax, ay, bx, by] = STRUTS[index]!;
    const [cx, cy, dx, dy] = STRUTS[index + 1]!;
    verticals.push([ax, ay, cx, cy], [bx, by, dx, dy]);
  }

  return (
    <svg role="img" aria-label="The verification pipeline drawn as a tensegrity column: build, tests, checks, lint and benchmark" viewBox="0 0 470 790" className="h-full max-h-[640px] w-auto">
      <defs>
        <linearGradient id="strut" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--color-strut-top)" />
          <stop offset="1" stopColor="var(--color-strut-bottom)" />
        </linearGradient>
      </defs>

      <ellipse cx="320" cy="740" rx="120" ry="10" fill="var(--color-ink)" opacity="0.08" />
      <line x1="300" y1="30" x2="300" y2="770" stroke="var(--color-signal-line)" strokeWidth="1.2" strokeDasharray="7 6" />
      <path d="M295 30h10l-5 8z M295 770h10l-5-8z" fill="var(--color-signal-line)" />

      {verticals.map(([x1, y1, x2, y2], index) => (
        <line key={`v${index}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-faint)" strokeWidth="1.1" />
      ))}
      {cables.map(([x1, y1, x2, y2], index) => (
        <line key={`c${index}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-signal-line)" strokeWidth="1.6" />
      ))}

      {STRUTS.map(([x1, y1, x2, y2], index) => (
        <g key={`s${index}`}>
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="url(#strut)" strokeWidth="13" strokeLinecap="round" />
          <line x1={x1} y1={y1 - 2} x2={x2} y2={y2 - 2} stroke="var(--color-strut-sheen)" strokeWidth="1.5" strokeLinecap="round" opacity="0.7" />
          <circle cx={x1} cy={y1} r="5" fill="var(--color-node)" stroke="var(--color-ink)" strokeWidth="2" />
          <circle cx={x2} cy={y2} r="5" fill="var(--color-node)" stroke="var(--color-ink)" strokeWidth="2" />
        </g>
      ))}

      {STRUTS.map(([x1, y1], index) => {
        const stage = STAGES[index]!;
        const labelY = y1 - 22;
        return (
          <g key={`l${index}`} style={displayText}>
            <text x="8" y={labelY} fontSize="15" fill="var(--color-ink)" letterSpacing="1.2">
              STAGE_{String(STAGES.length - index).padStart(2, "0")}
            </text>
            <text x="8" y={labelY + 22} fontSize="14" fill="var(--color-soft)" letterSpacing="1">
              {stage.name.toUpperCase()}
            </text>
            <polyline points={`${118},${labelY - 5} ${x1 - 36},${labelY - 5} ${x1 - 6},${y1 - 4}`} fill="none" stroke="var(--color-ink)" strokeWidth="1" />
          </g>
        );
      })}
    </svg>
  );
}

const FEATURES = [
  { label: "Agents", title: ["Parallel,", "isolated"], text: "Every model works in its own git worktree. Nothing touches your files until you accept." },
  { label: "Forecast", title: ["Cost before", "you run"], text: "Exact prompt tokens, and a cost range learned from your own past runs." },
  { label: "Verification", title: ["Proven,", "not promised"], text: "Build, tests, lint and type checks for each language in the project, from its profile." },
  { label: "Skills", title: ["Rules in", "one click"], text: "Optimization, sanitizer and latency rules for C++ projects, written for every agent." },
];

export function Welcome() {
  const apiKeySet = useStore((state) => state.apiKeySet);
  const chatgpt = useStore((state) => state.chatgpt);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);

  const providers = [
    { name: "Anthropic", mode: "API key", ready: apiKeySet },
    { name: "ChatGPT", mode: "Plan", ready: chatgpt.planUsage },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-[1_0_auto] flex-wrap items-center gap-10 px-12 py-10">
        <div className="flex max-w-[720px] min-w-[360px] flex-1 flex-col gap-7">
          <SectionLabel>Agent workbench · any language</SectionLabel>
          <h1 className="display text-[clamp(52px,5.6vw,104px)] leading-[0.94] font-medium tracking-[0.01em]">
            Agents
            <br />
            in balance
          </h1>
          <p className="max-w-[520px] text-[15px] leading-[1.9] text-soft">
            Run several AI agents on the same task, side by side, in C++, Rust, Python, TypeScript, Go, Java or your own language profile. Each result is built and tested before you accept a single line.
          </p>
          <div className="flex flex-col items-start gap-3">
            <PrimaryButton className="min-w-80" onClick={() => void chooseProject()}>
              Open a project
            </PrimaryButton>
            <OutlineButton glyph className="min-w-56" onClick={() => setSettingsOpen(true)}>
              Connect agents
            </OutlineButton>
          </div>
          <div className="flex flex-col gap-4 pt-2">
            <SectionLabel rule>Providers</SectionLabel>
            <div className="flex flex-wrap gap-x-10 gap-y-2">
              {providers.map((provider) => (
                <span key={provider.name} className="flex items-baseline gap-3">
                  <span className="display text-[16px] font-medium tracking-[0.1em]">{provider.name}</span>
                  <span className="label !text-[10px] !text-muted">{provider.mode}</span>
                  <span className={`label !text-[10px] ${provider.ready ? "!text-ink" : "!text-signal"}`}>{provider.ready ? "● Ready" : "○ Not connected"}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
        <div className="flex h-full min-h-[420px] flex-1 justify-center">
          <PipelineDiagram />
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-4 border-t border-rule">
        {FEATURES.map((feature, index) => (
          <div key={feature.label} className={`flex flex-col gap-4 px-8 pt-6 pb-8 ${index > 0 ? "border-l border-rule" : ""}`}>
            <span className="flex items-center gap-2.5">
              <span aria-hidden="true" className="flex items-center">
                <span className="h-px w-4 bg-signal-line" />
                <span className="h-1.5 w-1.5 rounded-full bg-signal-line" />
              </span>
              <span className="label">{feature.label}</span>
            </span>
            <h3 className="display text-[24px] leading-[1.15] font-medium tracking-[0.06em]">
              {feature.title[0]}
              <br />
              {feature.title[1]}
            </h3>
            <p className="max-w-[300px] text-[13px] leading-[1.8] text-soft">{feature.text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
