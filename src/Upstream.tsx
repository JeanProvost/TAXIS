import { useRef, useState } from "react";
import { labels, type Approval, type Review, type UpstreamReport } from "./api";
import { ApprovalDialog } from "./ApprovalDialog";
import { EvidenceGroups, Impact } from "./Evidence";
import { ReviewFiles, type Position, type Viewed } from "./ReviewFiles";
import "./upstream.css";

export type UpstreamProps = {
  session: string;
  apply: (approval: Approval) => void;
  busy: boolean;
  upstream: (selected: Review[]) => void;
  scope?: UpstreamReport;
  report?: UpstreamReport;
  controller?: AbortController;
};

type Repository = NonNullable<Review["repository"]>;

function numbered(lines: string[]) {
  let next: number | undefined;
  return lines.map(text => {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) next = Number(hunk[1]);
    const line = next !== undefined && (text.startsWith("+") || text.startsWith(" ")) ? next++ : null;
    return { text, line };
  });
}

function Evidence({ repo }: { repo: Repository }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState("");
  const [target, setTarget] = useState<number | null>(null);
  const excerpts = Object.entries(repo.diffs).map(([path, lines]) => ({ path, lines: numbered(lines) }));
  function show(path: string, line: number | null) {
    setFile(path);
    setTarget(line);
    dialog.current?.showModal();
    requestAnimationFrame(() => {
      const panel = dialog.current;
      if (!panel) return;
      panel.scrollTop = 0;
      panel.querySelector("mark")?.scrollIntoView({ block: "center" });
    });
  }
  return <>
    {repo.flags.length > 0 && <>
      <h3>Review flags</h3>
      <p>Pattern matches need human review. A match alone doesn’t establish a vulnerability.</p>
      {repo.flags.map(({ file: path, line, pattern }, index) => {
        const found = line !== null && excerpts.find(item => item.path === path)?.lines
          .some(row => row.line === line && row.text.startsWith("+"));
        return <button className="flag" key={index} disabled={!found} onClick={() => show(path, line)}>
          <b>{pattern}</b> · {path}{line !== null && `:${line}`}
          <small>{found ? "Show line ›" : "Exact excerpt unavailable"}</small>
        </button>;
      })}
    </>}
    <h3>File excerpts</h3>
    {excerpts.length === 0 && <p>No excerpts returned.</p>}
    {excerpts.map(item => <button className="link excerpt" key={item.path} onClick={() => show(item.path, null)}>
      {item.path}{item.lines.at(-1)?.text === "[truncated]" && " · Partial diff"}　›
    </button>)}
    <dialog ref={dialog} aria-label="Diff excerpt">
      <header><b>{file}{target !== null && `:${target}`}</b>
        <button className="secondary" onClick={() => dialog.current?.close()}>Close</button></header>
      <pre>{excerpts.find(item => item.path === file)?.lines.map(({ text, line }, index) =>
        <span key={index} className={text.startsWith("+") ? "addition" : text.startsWith("-") ? "deletion" : ""}>
          <i>{line}</i>{target !== null && line === target ? <mark>{text}</mark> : text}
        </span>)}</pre>
    </dialog>
  </>;
}

function CompleteReview({ repo, session, viewed, agents }: { repo: Repository; session: string; viewed: Viewed; agents: string[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [start, setStart] = useState<Position>();
  const files = repo.files ?? [];
  const pages = files.reduce((sum, file) => sum + file.pages, 0);
  function show(position: Position) {
    setStart(position);
    dialog.current?.showModal();
  }
  return <>
    <Impact repo={repo} agents={agents} show={show} />
    <h3>Complete diff</h3>
    <p>{files.length} changed file{files.length !== 1 && "s"} · {pages} page{pages !== 1 && "s"} · {viewed.pages.size} opened</p>
    <button className="secondary" onClick={() => show({ file: 0 })}>Open complete diff</button>
    <EvidenceGroups repo={repo} show={show} />
    <dialog ref={dialog} aria-label="Complete diff" onClose={() => setStart(undefined)}>
      <header><b>Complete diff</b>
        <button className="secondary" onClick={() => dialog.current?.close()}>Close</button></header>
      {start && <ReviewFiles session={session} repo={repo} start={start} viewed={viewed} />}
    </dialog>
  </>;
}

function Details({ item, apply, busy, session }: Pick<UpstreamProps, "apply" | "busy" | "session"> & { item: Review }) {
  const [pages, setPages] = useState<ReadonlySet<string>>(new Set());
  const viewed = { pages, add: (key: string) => setPages(previous => new Set(previous).add(key)) };
  const repo = item.repository;
  if (!repo) return null;
  const summary = repo.stat?.trim().split("\n").at(-1);
  const descriptions = Object.entries(repo.diffs).filter(([path, lines]) =>
    /(^|\/)SKILL\.md$/i.test(path) && lines.some(line => /^[+-]description\s*:/i.test(line)));
  return <article>
    <code>{item.path}</code>
    <code>{repo.remote}</code>
    <p>{item.agents.join(" / ")}　·　{repo.skills.map(skill => skill.name).sort().join(" · ")}</p>
    {item.state === "Failed" ? <p role="alert">{item.detail}</p> : <>
      <h3>What changed</h3>
      <p>{repo.behind} incoming · {repo.ahead} local · {repo.flags.length} flags{summary && ` · ${summary}`}</p>
      <code>{repo.branch || "Detached HEAD"} · {repo.currentSha?.slice(0, 10)} → {repo.upstreamSha?.slice(0, 10)}</code>
      {!repo.artifact && descriptions.map(([file]) => <p className="warning" key={file}>
        {file} · The description changed. Review when the skill should activate.
      </p>)}
      {repo.dirty && <p className="warning">Local changes present. Comparison uses committed content.</p>}
      {repo.warning && <p className="warning">{repo.warning}</p>}
      {repo.log && repo.log.length > 0 && <details><summary>Incoming commits ({repo.log.length} shown)</summary>
        {repo.log.map(entry => <code key={entry}>{entry}</code>)}</details>}
      {repo.stat && <details><summary>File changes</summary><pre>{repo.stat}</pre></details>}
      {repo.artifact ? <CompleteReview agents={item.agents} repo={repo} session={session} viewed={viewed} /> : <Evidence repo={repo} />}
      {repo.blocked && <p className="warning">{repo.blocked}</p>}
      {item.approval && <ApprovalDialog item={item} session={session} viewed={viewed} apply={apply} busy={busy} />}
    </>}
  </article>;
}

export function Upstream({ busy, upstream, scope, report, apply, session, checkoutPath }: UpstreamProps & { checkoutPath?: string }) {
  const initialPaths = checkoutPath ? [checkoutPath.toLowerCase()] : [];
  const [paths, setPaths] = useState(initialPaths);
  const choices = scope?.reviews.filter(item => item.repository) ?? [];
  const selected = choices.filter(item => item.state === "Ready" && paths.includes(item.path.toLowerCase()));
  const results = report?.reviews.filter(item => item.repository) ?? [];
  const unmanaged = scope?.reviews.filter(item => !item.repository) ?? [];
  return <div className="upstream">
    <p>Only selected repositories will be fetched. GitHub SSH addresses are shown as HTTPS destinations.</p>
    {checkoutPath && <p>Checkout from Review <code>{checkoutPath}</code></p>}
    <div className="coverage">
      <b>{scope ? `${choices.length} checkout${choices.length === 1 ? "" : "s"} · ${unmanaged.length} unmanaged skill${unmanaged.length === 1 ? "" : "s"}` : "Local discovery"}</b>
      <button className="link" disabled={busy} onClick={() => { setPaths(initialPaths); upstream([]); }}>
        {scope ? "Refresh scope" : "Find repositories"}　›
      </button>
    </div>
    {scope && <div className="columns">
      <section>
        <small>Choose repositories</small>
        {scope.errors.map((error, index) => <p className="warning" key={index}>{error}</p>)}
        {!choices.length && <p>No eligible checkouts found. Add a skills folder in Settings or run a local scan.</p>}
        {choices.map(item => <label key={item.path} className="choice">
          <input type="checkbox" disabled={busy || item.state !== "Ready"} checked={selected.includes(item)}
            onChange={event => setPaths(event.target.checked ? [...paths, item.path.toLowerCase()] :
              paths.filter(path => path !== item.path.toLowerCase()))} />
          <span><b>{item.name}</b> · {item.repository?.skills.length} skill{item.repository?.skills.length === 1 ? "" : "s"}
            <small>{item.agents.join(" / ")} · {item.repository?.branch || "Detached HEAD"}</small>
            <code>{item.path}</code><code>{item.repository?.remote}</code>
            {item.state === "Failed" && <span className="warning">{item.detail}</span>}
          </span>
        </label>)}
        {choices.length > 0 && <button className="primary" disabled={busy || !selected.length} onClick={() => upstream(selected)}>
          Fetch selected ({selected.length})
        </button>}
        {unmanaged.length > 0 && <details><summary>Unmanaged skills ({unmanaged.length})</summary>
          {unmanaged.map(item => <code key={item.path}>{item.path}</code>)}</details>}
      </section>
      <div>
        <small>Last check{report && " / " + new Date(report.time).toLocaleString()}</small>
        {!report && <p>Fetch selected repositories to see incoming commits, flags and file excerpts here. No updates will be applied.</p>}
        {report && <p>{results.length} checked · {results.filter(item => item.state === "Failed").length} failed · {results.filter(item => item.repository?.behind).length} with updates</p>}
        {report?.errors.map((error, index) => <p className="warning" key={index}>{error}</p>)}
        {results.map((item, index) => <details className="checkout" key={report?.time + item.path}
          open={checkoutPath ? item.path.toLowerCase() === checkoutPath.toLowerCase() : index === 0}>
          <summary><b>{item.name}</b>　<span className={item.state === "Current" ? "" : "warning"}>{labels[item.state]}</span></summary>
          {item.repository?.completeEvidence != null && <p className={item.repository.completeEvidence ? "" : "warning"}>
            {item.repository.completeEvidence ? "Complete review evidence" : "Incomplete review evidence"}
          </p>}
          <Details item={item} apply={apply} busy={busy} session={session} />
        </details>)}
      </div>
    </div>}
  </div>;
}
