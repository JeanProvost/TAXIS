import { useEffect, useState } from "react";
import { inspectProject, type Action, type Approval, type Coverage, type Inspection, type Workspace } from "./api";
import { ApprovalDialog } from "./ApprovalDialog";
import "./instructions.css";

function comparison(target: Coverage | undefined, core: string | null | undefined) {
  if (!target) return "Not tracked";
  if (target.issue) return target.issue;
  const file = target.files[0];
  if (!file?.seen.hash) return "File missing";
  if (file.seen.invalidMarkers) return "Invalid markers · installation blocked";
  if (!file.seen.blockHash) return "No managed block";
  if (!core) return "Source unavailable";
  if (file.seen.blockHash === core) return "In sync";
  if (!file.matchedCore) return "Mismatch, origin unknown";
  if (file.matchedCore === core) return "Destination edited";
  return file.matchedCore === file.seen.blockHash ? "Source edited" : "Both changed";
}

export function SharedRules({ sources, settings, session, apply, busy }: {
  sources: Coverage[]; settings: () => void; session: string; busy: boolean; apply: (approval: Approval) => void;
}) {
  const source = sources.find(item => item.source.kind === "Core");
  const hash = !source?.issue && source?.files[0]?.seen.hash;
  return <section className="rules">
    <div className="ruleHead">
      <div><small>Shared source</small><h2>core.md</h2>
        <code>{source?.source.path ?? "Add shared rules and global files in Settings"}</code></div>
      <button className="link" onClick={settings}>Manage sources　›</button>
    </div>
    {source && !hash && <p className="warning">{source.issue ?? "Source missing"}</p>}
    <div className="targets">
      {["Codex", "Claude Code"].map(agent => {
        const target = sources.find(row => row.source.kind === "Global" && row.source.agent === agent);
        const status = comparison(target, hash || null);
        const file = target?.files[0];
        return <div key={agent}>
          <small>{agent}</small>
          <b>{agent === "Codex" ? "AGENTS.md" : "CLAUDE.md"}</b>
          <span className={status === "In sync" ? "matched" : "warning"}>{status}</span>
          {target && <code>{target.source.path}</code>}
          {!target?.issue && file?.seen.overridePresent &&
            <p className="warning">AGENTS.override.md detected. It may take precedence.</p>}
          {!target?.issue && file?.reviewedPersonal && file.seen.personalHash && file.seen.personalHash !== file.reviewedPersonal &&
            <p>Personal text changed outside the managed block.</p>}
        </div>;
      })}
    </div>
    <ApprovalDialog session={session} apply={apply} busy={busy} />
  </section>;
}

function Layer({ layer, codex, anyClaude }: {
  layer: Inspection["layers"][number]; codex: boolean; anyClaude: boolean;
}) {
  const { agents, override, claude, importLine } = layer;
  return <div className="layer">
    <code>{layer.directory}</code>
    {codex ? <>
      {override && <b>AGENTS.override.md</b>}
      {agents && (override ? <p className="warning">AGENTS.md may be shadowed by this override.</p> : <b>AGENTS.md</b>)}
      {!agents && !override && <span>No nonempty Codex file detected</span>}
    </> : <>
      {claude && <b>CLAUDE.md</b>}
      {importLine && <p className={agents ? "matched" : "warning"}>
        Line {importLine} imports AGENTS.md{agents ? "" : " · target missing or empty"}
      </p>}
      {agents && !importLine && (anyClaude ?
        <p className="warning">Check import · AGENTS.md detected without a local @AGENTS.md import.</p> :
        <span>AGENTS.md · possible fallback</span>)}
      {!claude && !agents && <span>No Claude or shared file detected</span>}
    </>}
  </div>;
}

type ProjectProps = Workspace & { session: string; run: (action: Action) => void; busy: boolean; settings: () => void };
export function Projects({ sources, history, session, busy, run, settings }: ProjectProps) {
  const projects = sources.filter(row => row.source.kind === "Project");
  const [project, setProject] = useState(projects[0]?.source.path ?? "");
  const [directory, setDirectory] = useState("");
  const [agent, setAgent] = useState("Codex");
  const [inspection, setInspection] = useState<Inspection>();
  const [error, setError] = useState<string>();
  const [scope, setScope] = useState({ project, directory });
  const global = sources.find(row => row.source.agent === agent && row.source.kind === "Global");
  const lastScan = projects.find(row => row.source.path === project)?.attempt;
  useEffect(() => {
    if (!scope.project) return;
    const controller = new AbortController();
    setInspection(undefined);
    setError(undefined);
    inspectProject(session, scope, controller.signal).then(result => {
      if (!controller.signal.aborted) setInspection(result);
    }, () => {
      if (!controller.signal.aborted) setError("Could not inspect this directory. Check the project, relative path and access.");
    });
    return () => controller.abort();
  }, [session, scope, lastScan]);

  if (!projects.length) return <section><h2>Choose a project to inspect</h2>
    <p>Register a project folder to inspect instruction order, imports and lessons marked global.</p>
    <button className="link" onClick={settings}>Add a project in Settings　›</button></section>;

  const layers = inspection?.layers ?? [];
  const anyClaude = layers.some(row => row.claude);
  const importIssues = layers.some(row => row.importLine ? !row.agents : anyClaude && row.agents);
  const reviewed = new Set(history.filter(entry => entry.action === "Lesson reviewed").map(entry => entry.hash));
  const lessons = inspection?.lessons ?? [];
  return <div className="projects">
    <form onSubmit={event => { event.preventDefault(); setScope({ project, directory }); }}>
      <label>Project<select value={project} onChange={event => {
        setProject(event.target.value); setDirectory(""); setScope({ project: event.target.value, directory: "" });
      }}>{projects.map(row => <option key={row.source.path}>{row.source.path}</option>)}</select></label>
      <label>Agent<select value={agent} onChange={event => setAgent(event.target.value)}>
        <option>Codex</option><option>Claude Code</option></select></label>
      <label>Working directory<input value={directory} placeholder="Project root" onChange={event => setDirectory(event.target.value)} /></label>
      <button className="primary" disabled={busy}>Inspect</button>
    </form>
    {error ? <p role="alert">{error}</p> : !inspection ? <p role="status">Inspecting files…</p> :
      <div className="columns">
        <section>
          <small>{agent} / File evidence</small>
          <h2>Likely instruction order</h2>
          <p>Loading is unverified. Confirm the active instructions in a fresh agent session.</p>
          <div className="layer">
            <small>Global</small>
            <code>{global?.source.path ?? "Global file not tracked"}</code>
            {global && (global.issue || !global.files[0]?.seen.hash) && <span className="warning">Global file unavailable</span>}
            {global?.files[0]?.seen.overridePresent && <p className="warning">AGENTS.override.md may override the global file.</p>}
          </div>
          {layers.map(layer => <Layer key={layer.directory} layer={layer} codex={agent === "Codex"} anyClaude={anyClaude} />)}
        </section>
        <div>
          <section>
            <h2>Migration checklist</h2>
            <p>{layers[0]?.commands ? "Commands heading detected. Verify each command." : "Check the Commands section in the root AGENTS.md."}</p>
            <p>{layers.some(layer => layer.duplicatedRules) ? "Possible duplicate global rules detected." : "Check for copied global rules and local overrides."}</p>
            <p className={importIssues ? "warning" : ""}>{importIssues ? "Check Claude imports along this path." : "Confirm Claude imports for this project."}</p>
            <p>Start a fresh session and verify the project commands and stop rule.</p>
          </section>
          <section>
            <small>Manual promotion</small>
            <h2>Global lessons</h2>
            {lessons.length === 0 ? <p>No entries marked global on this path.</p> :
              <p>Copy keepers into core.md manually. Reviewing a lesson leaves the project log unchanged.</p>}
            {lessons.map(lesson => <details key={lesson.path + lesson.line}>
              <summary>{lesson.text.split("\n")[0]?.slice(3)} · {reviewed.has(lesson.hash) ? "Reviewed" : "Review"}</summary>
              <code>{lesson.path} · line {lesson.line}</code>
              <pre>{lesson.text}</pre>
              {!reviewed.has(lesson.hash) && <button className="secondary" disabled={busy}
                onClick={() => run({ path: "lesson", scope, hash: lesson.hash })}>Mark lesson reviewed</button>}
            </details>)}
          </section>
        </div>
      </div>}
  </div>;
}
