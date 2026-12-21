import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Action, Coverage, Source, Tracked, Workspace } from "./api";
import { SkillGuide, SkillSource } from "./SkillSource";
import { Sources } from "./Sources";
import { Projects, SharedRules } from "./Instructions";
import { hasIncoming, managedSkills, repositories, Upstream, type UpstreamProps, type UpstreamView } from "./Upstream";
import { presentSkills, skillName, SkillCoverage, type Metric } from "./Coverage";
import { History, type HistoryView } from "./History";
import { UpdateNotes } from "./UpdateNotes";
import { Overview } from "./Overview";
import { cacheReplacements, cacheVersion, LocalReview, ReplacementPaths, type Replacement } from "./LocalReview";
import "./dashboard.css";

const pages = ["Overview", "Skills", "Upstream", "Instructions", "Projects", "History", "Settings"] as const;
const compactScreen = window.matchMedia("(max-width: 1199px)");
function subscribeScreen(listener: () => void) {
  compactScreen.addEventListener("change", listener);
  return () => compactScreen.removeEventListener("change", listener);
}
type Page = typeof pages[number];
const icons = ["M3 19V5m0 14h18M7 15v-3m5 3V7m5 8V9", "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  "M12 3v13M6 10l6 6 6-6M3 16v5h18v-5",
  "M5 2h14v20H5zM9 8h6M9 12h6M9 16h4", "M2 5h8l2 3h10v12H2zM2 10h20",
  "M3 12a9 9 0 1 0 2-6L3 8M3 3v5h5M12 7v6l4 2",
  "M3 7h5m4 0h9M3 17h9m4 0h5M8 4h4v6H8zM12 14h4v6h-4z"];
export type Row = { file: Tracked; coverage: Coverage; name: string; category: string };
function describe({ file, coverage }: Row) {
  if (coverage.issue) return "Stale";
  if (!file.seen.hash) return "Removed";
  if (!file.pending) return "Unchanged";
  if (!file.reviewed) return "Added";
  if (file.savedForReview && file.reviewed === file.seen.hash) return "Saved";
  if (coverage.source.kind === "Global")
    return file.reviewedBlock === file.seen.blockHash && file.seen.blockHash ? "Personal edit" : "Global edit";
  return "Modified";
}

function Inspector({ row, core, close, review, busy, namesakes, select, run, pair, session, save, openUpstream }: {
  row: Row; core?: string | null; close: () => void; review: () => void; busy: boolean;
  namesakes: Row[]; select: (revision: string) => void; run: (action: Action) => void;
  pair?: Replacement; session: string; save: (approval: string) => Promise<string | undefined>;
  openUpstream: (checkout: string) => void;
}) {
  const { file, coverage, name, category } = row;
  const { seen } = file;
  const checkout = file.installation?.kind === "Git managed" ? file.installation.repository : null;
  const cache = ["Codex cache", "Claude plugins"].includes(coverage.source.agent) && !!file.installation?.version;
  return <aside className="inspector" aria-label="File details">
    <button className="close" aria-label="Close details" onClick={close}>×</button>
    <small>{coverage.source.agent} · {category}</small>
    <h2>{name}</h2>
    {category === "Skills" && seen.hash && !coverage.issue &&
      <SkillGuide key={"guide-" + file.revision} revision={file.revision} session={session} />}
    <h3>{pair ? "Cache replacement" : describe(row)}</h3>
    <p>{coverage.issue ? "Showing the last successful scan. Resolve the source issue and scan again." :
      pair ? "The cache contains a different version at a new path. The active installation is unverified." :
      !seen.hash ? "The file was absent during the last complete check." : !file.reviewed ? "The last local scan found a new file." :
      file.savedForReview ? "A saved edit is ready for review." : file.pending ? "The file changed since its last review." :
      "This version matches your local baseline."}</p>
    {pair && <ReplacementPaths pair={pair} selected={file.revision} select={select} />}
    {!pair && cache && <p>Cached version {file.installation?.version} · active installation unverified.</p>}
    <LocalReview key={file.revision + (pair?.removed.file.revision ?? "")} {...{ row, pair, session, busy, save }} />
    <div className="reviewActions">
      {file.pending && <button className="primary" disabled={busy || !!coverage.issue} onClick={review}>
        {pair ? (row === pair.removed ? "Mark previous path as reviewed" : "Mark new path as reviewed") : "Mark as reviewed"}
      </button>}
      {checkout && <button className="link" disabled={busy} onClick={() => openUpstream(checkout)}>Review this checkout upstream</button>}
    </div>
    {coverage.source.kind === "Global" && !coverage.issue && seen.hash && <p>{seen.invalidMarkers ? "Invalid markers · installation blocked" :
      !seen.blockHash ? "No managed block detected." :
      !core ? "Add core.md to compare shared rules." : core === seen.blockHash ?
        "Managed block matches core.md." : "Managed block differs from core.md."}</p>}
    <details>
      <summary>File details</summary>
      {!pair && <code>{seen.path}</code>}
      {file.installation && <>
        <p>{file.installation.kind}{file.installation.plugin && " · " + file.installation.plugin}</p>
        {file.installation.evidence && <p>{file.installation.evidence}</p>}
        {file.installation.repository && <code>{file.installation.repository}</code>}
      </>}
      <div className="hashes">
        <small>SHA-256 / Reviewed</small><code>{file.reviewed ?? "Absent"}</code>
        <small>Latest scan</small><code>{seen.hash ?? "Absent"}</code>
      </div>
      {coverage.success && <p>Last successful check<br />{new Date(coverage.success).toLocaleString()}</p>}
    </details>
    {coverage.source.kind === "Skills" && <SkillSource key={seen.path} {...{ row, namesakes, select, run, busy }} />}
  </aside>;
}

type Props = UpstreamProps & {
  outcomes: Workspace["history"];
  dismiss: () => void;
  workspace: Workspace; suggestions: Source[]; busy: boolean; error?: string;
  run: (action: Action, showError?: boolean) => Promise<Workspace | string>;
};
export function Dashboard({ workspace: { sources, history, saveSnapshots }, suggestions, busy, error, run, session, outcomes, dismiss, ...remote }: Props) {
  const incoming = repositories(remote.report).filter(hasIncoming).length;
  const [page, setPage] = useState<Page>("Overview");
  const [query, search] = useState("");
  const [metric, setMetric] = useState<Metric>();
  const [pageFilter, setPageFilter] = useState("All");
  const [pageSelection, setPageSelection] = useState<string>();
  const [searchFilter, setSearchFilter] = useState("All");
  const [searchSelection, setSearchSelection] = useState<string>();
  const [historyView, setHistoryView] = useState<HistoryView>("Scans");
  const [upstreamView, setUpstreamView] = useState<UpstreamView>();
  const [incompleteOnly, setIncompleteOnly] = useState(false);
  const [upstreamCheckout, setUpstreamCheckout] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDialogElement>(null);
  const compact = useSyncExternalStore(subscribeScreen, () => compactScreen.matches);
  const rows = sources.flatMap(coverage => coverage.files.map(file => {
    const parts = file.seen.path.split(/[\\/]/);
    const skill = coverage.source.kind === "Skills";
    return { file, coverage, name: parts.at(skill ? -2 : -1) ?? file.seen.path,
      category: skill ? "Skills" : parts.at(-1)?.toUpperCase() === "LESSONS.MD" ? "Lessons" : "Instructions" };
  })).filter(row => row.file.seen.hash || row.file.pending);
  const skills = presentSkills(rows);
  const management = managedSkills(skills, remote.scope);
  const pending = rows.filter(row => row.file.pending);
  const replacements = cacheReplacements(pending);
  const queueCount = pending.length - replacements.size / 2;
  const incomplete = sources.filter(row => !row.optionalMissing && (row.issue || row.skippedLinks)).length;
  const term = query.trim().toLowerCase();
  const filter = term ? searchFilter : pageFilter;
  const setFilter = term ? setSearchFilter : setPageFilter;
  const selection = term ? searchSelection : pageSelection;
  const select = term ? setSearchSelection : setPageSelection;
  const tracked = sources.filter(row => !row.optionalMissing).length;
  const inventory = page === "Skills" && !term;
  const queue = page === "History" && historyView === "Local changes" && !term;
  const byName = inventory && !metric?.copies;
  const available = term ? rows.filter(({ file, coverage }) =>
    [file.seen.path, coverage.source.agent, file.installation?.kind, file.installation?.plugin,
      file.mapping?.state, file.mapping?.method, file.mapping?.repository].join(" ").toLowerCase().includes(term))
    : queue ? pending : inventory ? metric ? management.filter(metric.matches) : rows.filter(row => row.category === "Skills")
    : rows.filter(row => row.category !== "Skills");
  const groups = inventory ? [...new Set(available.map(row => row.file.installation?.kind ?? "Unclassified"))].sort()
    : ["Skills", "Instructions", "Lessons"];
  const group = (row: Row) => inventory ? row.file.installation?.kind ?? "Unclassified" : row.category;
  const visible = available.filter(row => filter === "All" || group(row) === filter);
  const named = new Map<string, [Row, ...Row[]]>();
  for (const row of visible) {
    const key = byName ? skillName(row) : queue ?
      replacements.get(row.file.revision)?.added.file.revision ?? row.file.revision : row.file.revision;
    const existing = named.get(key);
    if (existing) existing.push(row);
    else named.set(key, [row]);
  }
  const entries = [...named.values()].flatMap(list => {
    const pair = queue ? replacements.get(list[0].file.revision) : undefined;
    const shown = pair?.added ?? list.find(row => row.file.pending || row.coverage.issue) ?? list[0];
    return [{ shown, list, pair }];
  });
  const selected = visible.find(row => row.file.revision === selection) ?? entries[0]?.shown;
  const origins = (["Verified", "Candidate", "Unknown", "Failed"] as const).map(state =>
    `${available.filter(row => row.file.mapping?.state === state).length} ${state.toLowerCase()}`).join(" · ");
  const setup = !term && page === "Settings";
  const last = sources.flatMap(item => item.success && !item.optionalMissing ? [item.success] : []).sort().at(-1);
  function changeHistory(view: HistoryView) {
    setHistoryView(view); setPageFilter("All"); setPageSelection(undefined);
  }
  function navigate(next: Page, view?: HistoryView) {
    setMetric(undefined); setPage(next); search(""); setPageFilter("All"); setPageSelection(undefined);
    setUpstreamCheckout(undefined); setUpstreamView(undefined); setIncompleteOnly(false);
    if (next === "History") changeHistory(view ?? (queueCount ? "Local changes" : "Scans"));
    window.scrollTo(0, 0);
  }
  function close() {
    detail.current?.close();
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return;
      if (event.ctrlKey && event.key.toLowerCase() === "k") {
        event.preventDefault(); input.current?.select();
      }
      if (event.key === "Escape") { search(""); input.current?.blur(); }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const selectedPair = queue && selected ? replacements.get(selected.file.revision) : undefined;
  const inspector = selected && <Inspector row={selected} pair={selectedPair} session={session}
    core={rows.find(row => row.coverage.source.kind === "Core" && !row.coverage.issue)?.file.seen.hash}
    namesakes={(inventory ? available : rows).filter(row => row.category === "Skills" && skillName(row) === skillName(selected))}
    select={select} run={run} close={close} busy={busy}
    save={async approval => {
      const result = await run({ path: "edit/save", approval }, false);
      if (typeof result === "string") return result;
      const updated = result.sources.find(row => row.source.path === selected.coverage.source.path)?.files
        .find(file => file.seen.path === selected.file.seen.path);
      if (updated) select(updated.revision);
      close();
    }}
    openUpstream={path => {
      close();
      navigate("Upstream");
      setUpstreamCheckout(path);
      if (![...remote.scope?.reviews ?? [], ...remote.report?.reviews ?? []].some(item => item.path.toLowerCase() === path.toLowerCase()))
        remote.upstream([]);
    }}
    review={() => {
      close();
      if (selectedPair) select((selected === selectedPair.removed ? selectedPair.added : selectedPair.removed).file.revision);
      void run({ path: `review/${selected.file.revision}` });
    }} />;
  return <div className="shell" onKeyDown={event => {
    if (event.target !== input.current && !results.current?.contains(event.target as Node)) return;
    const list = results.current?.querySelectorAll("button");
    if (!list?.length) return;
    const index = Array.from(list).findIndex(button => button === event.target);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      list[Math.max(0, Math.min(list.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
    }
    if (event.key === "Enter") {
      event.preventDefault();
      list[Math.max(0, index)]?.click();
    }
  }}>
    <nav aria-label="Workspace">
      <div className="brand"><i>///</i> TAXIS</div>
      <small>Workspace</small>
      {pages.map((item, index) => <button key={item} aria-current={!term && page === item ? "page" : undefined}
        aria-label={item === "History" && queueCount ? `History, ${queueCount} local change${queueCount === 1 ? "" : "s"}` : undefined}
        onClick={() => navigate(item)} title={item}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons[index]} /></svg>
        {item}{item === "History" && queueCount > 0 && <b className="historyBadge" aria-hidden="true">{queueCount}</b>}
        {item === "Upstream" && incoming > 0 && <b>{incoming}</b>}
      </button>)}
      <small>Local workspace</small>
    </nav>
    <div className="desk">
      <header>
        <span>Workspace　/　{term ? "Search" : page}</span>
        <label className="search"><input ref={input} placeholder="Search skills, files, projects" aria-label="Search all sources"
          value={query} onChange={event => { search(event.target.value); setSearchFilter("All"); setSearchSelection(undefined); }} /><kbd>Ctrl K</kbd></label>
        <small>{last ? "Last successful local scan " + new Date(last).toLocaleString() : "No successful local scan yet"}</small>
        <button className="primary" disabled={busy || !sources.length} onClick={() => run({ path: "scan" })}>{busy ? "Working…" : "Scan locally"}</button>
      </header>
      <main>
        <h1>{term ? "Search results" : setup ? "Sources" : page}</h1>
        {!term && page === "Overview" && <p className="localScanTime">{last ? "Last successful local scan " + new Date(last).toLocaleString() : "No successful local scan yet"}</p>}
        {error && <p role="alert">{error}</p>}
        {outcomes.length > 0 && <section className="outcomes" role="status">
          <button className="link" onClick={dismiss}>Dismiss</button>
          {outcomes.map(entry => <div key={entry.path}><b>{entry.action}</b><code>{entry.path}</code>
            {entry.notes && <UpdateNotes notes={entry.notes} session={session} />}
          </div>)}
          {outcomes.some(entry => entry.action.startsWith("Rules installed")) &&
            <p>Start fresh agent sessions to load the installed rules.</p>}
        </section>}
        {busy && <p role="status">{remote.controller ? <>Scanning…　<button className="link" onClick={() => remote.controller?.abort()}>Cancel</button></> : "Saving and verifying changes…"}</p>}
        {page === "Overview" && <div hidden={!!term}>
          <Overview {...{ sources, history }} skills={management} pending={pending.length} changeGroups={queueCount}
            scope={remote.scope} report={remote.report} upstreamFailure={remote.upstreamFailure}
            openSkills={item => { navigate("Skills"); setMetric(item); }}
            openHistory={view => navigate("History", view)}
            openUpstream={view => { navigate("Upstream"); setUpstreamView(view); }}
            openSources={showIncomplete => { navigate("Settings"); setIncompleteOnly(showIncomplete); }} />
        </div>}
        {page === "Upstream" && <div hidden={!!term}>
          <Upstream key={upstreamCheckout} {...remote} {...{ session, busy, sources, run }}
            skills={management} view={upstreamView} checkoutPath={upstreamCheckout} />
        </div>}
        {page === "Projects" && <div hidden={!!term}>
          <Projects {...{ sources, history, saveSnapshots, session, busy, run }} settings={() => navigate("Settings")} />
        </div>}
        {page === "Settings" && <div hidden={!!term}>
          <Sources {...{ sources, suggestions, busy, run, saveSnapshots, incompleteOnly }} clearFilter={() => setIncompleteOnly(false)} />
        </div>}
        {page === "History" && <div hidden={!!term}>
          <History {...{ history, session, busy }} view={historyView} onView={changeHistory} apply={remote.apply} />
        </div>}
        {(term || queue || inventory || page === "Instructions") && <>
          {queue && <h2>Local changes to review</h2>}
          {queue ? <p>{queueCount} change {queueCount === 1 ? "group" : "groups"} · {pending.length} {pending.length === 1 ? "file" : "files"}</p> :
            <p>{metric && byName ? `${new Set(available.map(skillName)).size} names · ` : ""}
              {available.length} {inventory ? "skill file" : "result"}{available.length !== 1 && "s"} across {tracked} local source{tracked !== 1 && "s"}
              {inventory && " · Includes marketplace sources and cached versions"}</p>}
          {inventory && <p>{available.some(row => row.file.mapping) ? `Source evidence: ${origins}` : "Scan locally to resolve skill sources."}</p>}
          {!term && page === "Instructions" && <SharedRules sources={sources} settings={() => navigate("Settings")}
            session={session} busy={busy} apply={remote.apply} />}
          {inventory && <button className="link" onClick={() => navigate("Upstream")}>
            {remote.report ? `Upstream · ${incoming} with updates · ${remote.report.reviews.filter(row => row.state === "Failed").length} failed` : "Check upstream updates"}　›
          </button>}
          {!queue && <div className="coverage"><b>Coverage</b>
            <span className={incomplete ? "warning" : ""}>{tracked - incomplete} complete　/　{incomplete} incomplete</span>
            <button className="link" onClick={() => navigate("Settings")}>View sources　›</button>
          </div>}
          {inventory && <SkillCoverage skills={management} sources={sources} report={remote.report}
            choose={item => { navigate("Skills"); setMetric(item); }} />}
          {inventory && metric && <p>{metric.label}　<button className="link" onClick={() => navigate("Skills")}>Clear filter</button></p>}
          <div className={queue ? "columns localQueue" : "columns"}>
            <div>
              <div className={inventory ? "tabs inventory" : "tabs"}>{["All", ...groups].map(item =>
                <button key={item} aria-pressed={filter === item} onClick={() => { setFilter(item); select(undefined); }}>
                  {item}{!queue && "　" + (item === "All" ? available.length : available.filter(row => group(row) === item).length)}
                </button>)}</div>
              <div ref={results}>
                {entries.map(({ shown: row, list, pair }) => <button className="row" key={row.coverage.source.path + "|" + row.file.seen.path}
                  aria-pressed={!!selected && list.includes(selected)}
                  onClick={event => {
                    select(row.file.revision);
                    if (compact) {
                      event.currentTarget.focus();
                      detail.current?.showModal();
                    }
                  }}>
                  <span><b>{row.name}</b><span>{pair ?
                    row.coverage.source.agent + " · " + (row.file.installation?.plugin ?? row.name) + " · " +
                    cacheVersion(pair.removed) + " → " + cacheVersion(pair.added) : inventory && list.length > 1
                    ? `${list.length} files with this name　/　${[...new Set(list.map(item => item.coverage.source.agent))].join(", ")}`
                    : queue ? row.coverage.source.agent + " · " + (row.file.installation?.version
                      ? (row.file.installation.plugin ?? row.category) + " · " + row.file.installation.version
                      : row.file.seen.path.split(/[\\/]/).at(-2) ?? row.category)
                      : `${row.coverage.source.agent}　/　${row.file.installation?.kind ?? row.category}`}</span></span>
                  <em className={row.file.pending || row.coverage.issue ? "warning" : ""}>{pair ? "Cache replacement" : describe(row)}</em>
                </button>)}
                {!visible.length && <p className="empty">{term || filter !== "All" ? "No matches." : queue ?
                  incomplete ? "No known changes. Some sources need attention." : "No changes since your last review." : "No files in this view."}
                  {!term && filter === "All" && <button className="link" onClick={() =>
                    navigate(incomplete || !queue || !rows.length ? "Settings" :
                      rows.some(row => row.category === "Skills") ? "Skills" : "Instructions")}>
                    {incomplete || !queue || !rows.length ? "Manage sources" :
                      rows.some(row => row.category === "Skills") ? "Browse skills" : "Browse instructions"}　›
                  </button>}
                </p>}
              </div>
            </div>
            {compact ? <dialog className="compactDetail" aria-label="File inspector" ref={detail}>{inspector}</dialog>
              : selected && <div className="detail">{inspector}</div>}
          </div>
          {queue && <details className="queueCoverage">
              <summary className={incomplete ? "warning" : undefined}>Scan coverage · {incomplete ?
                "Some sources need attention" : "All tracked sources checked"}</summary>
              <p>{tracked - incomplete} complete · {incomplete} incomplete</p>
              <button className="link" onClick={() => navigate("Settings")}>View sources　›</button>
          </details>}
        </>}
      </main>
    </div>
  </div>;
}
