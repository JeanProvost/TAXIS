import { useRef, useState } from "react";
import type { Coverage, Workspace } from "./api";
import { skillName, type Metric } from "./Coverage";
import { scanTitles, type HistoryView } from "./History";
import { hasIncoming, linkedStatus, repositories, type ManagedSkill, type UpstreamProps, type UpstreamView } from "./Upstream";

type Props = Pick<UpstreamProps, "scope" | "report" | "upstreamFailure"> & Pick<Workspace, "sources" | "history"> & {
  skills: ManagedSkill[];
  pending: number;
  changeGroups: number;
  openSkills: (metric: Metric) => void;
  openHistory: (view: HistoryView) => void;
  openUpstream: (view: UpstreamView) => void;
  openSources: (incomplete: boolean) => void;
};

const filters = ["Shared", "Differences", "All"] as const;
const previewSize = 8;
const managementGroups = ["Git-managed", "Linked", "Plugin-managed and bundled", "Unlinked", "Local-only", "Excluded", "Unresolved"] as const;
const palette = ["--accent", "--success", "--warning", "--chart-blue", "--chart-violet", "--failure", "--muted"];
const date = (time: string) => new Date(time).toLocaleString();
const countLabel = (count: number, singular: string, plural = singular + "s") => `${count} ${count === 1 ? singular : plural}`;
const agentName = ({ source }: Coverage) =>
  source.agent === "Codex cache" ? "Codex" : source.agent === "Claude plugins" ? "Claude Code" : source.agent;

function repositorySummary({ scope, report, upstreamFailure, history }: Props) {
  const checked = repositories(report);
  const incoming = checked.filter(hasIncoming);
  const selectable = scope?.reviews.filter(item => item.repository && item.state === "Ready") ?? [];
  const checkedPaths = new Set(checked.map(item => item.path.toLowerCase()));
  const unchecked = selectable.filter(item => !checkedPaths.has(item.path.toLowerCase())).length;
  const failed = checked.filter(item => item.state === "Failed").length;
  const partial = checked.filter(item => item.repository?.completeEvidence === false || item.repository?.warning).length;
  const blocked = incoming.filter(item => item.repository?.blocked || !item.approval).length;
  const notices = report?.errors.length ?? scope?.errors.length ?? 0;
  const unavailable = scope?.reviews.filter(item => item.state !== "Ready" && item.state !== "Unmanaged" &&
    !checkedPaths.has(item.path.toLowerCase())).length ?? 0;
  const coverage = [[unchecked, "unchecked"], [failed, "failed"], [partial, "partial"],
    [unavailable, "unavailable"], [notices, "scope notices"]] as const;
  const gaps = coverage.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
  const last = history.find(entry => entry.scan?.kind === "Upstream");
  return { incoming: incoming.length, blocked, gaps,
    caption: upstreamFailure ? "Latest check failed or was canceled" : report ? `Git checked ${date(report.time)}` :
      last ? `Previous Git check ${date(last.time)}. Check again for current results.` : "Git repositories unchecked" };
}

function recentActivity(history: Workspace["history"]) {
  const ordered = [...history].sort((first, second) => Date.parse(second.time) - Date.parse(first.time));
  const scans = new Map<string, number>();
  for (const { scan } of ordered) if (scan) scans.set(scan.id, (scans.get(scan.id) ?? 0) + 1);
  const seen = new Set<string>();
  return ordered.filter(({ scan }) => {
    if (!scan) return true;
    if (seen.has(scan.id)) return false;
    seen.add(scan.id);
    return true;
  }).slice(0, 5).map(entry => {
    const name = entry.path.split(/[\\/]/).filter(Boolean).at(-1);
    const action = entry.scan ? scanTitles[entry.scan.kind] : entry.action.split(" · ")[0];
    return { ...entry, action, name: entry.scan ? countLabel(scans.get(entry.scan.id) ?? 1, "check") : name };
  });
}

export function Overview(props: Props) {
  const { skills, sources, history, pending, changeGroups, openSkills, openHistory, openUpstream, openSources } = props;
  const [filter, setFilter] = useState<typeof filters[number]>("Shared");
  const [expanded, setExpanded] = useState(false);
  const matrix = useRef<HTMLHeadingElement>(null);
  const roots = sources.filter(row => row.source.kind === "Skills");
  const agents = [...new Set(roots.map(agentName))].sort();
  const incomplete = sources.filter(row => !row.optionalMissing && (row.issue || row.skippedLinks > 0)).length;
  const incompleteAgents = new Set(roots.filter(row => !row.optionalMissing && (!row.success || row.issue || row.skippedLinks > 0)).map(agentName));
  const byAgent = new Map(agents.map(agent => [agent, skills.filter(row => agentName(row.coverage) === agent)]));
  const largest = Math.max(1, ...[...byAgent.values()].map(rows => rows.length));
  const byName = new Map<string, ManagedSkill[]>();
  for (const row of skills) {
    const name = skillName(row);
    const copies = byName.get(name);
    if (copies) copies.push(row);
    else byName.set(name, [row]);
  }
  const comparisons = [...byName].sort(([first], [second]) => first.localeCompare(second)).map(([key, rows]) => {
    const cells = agents.map(agent => ({ agent, copies: rows.filter(row => agentName(row.coverage) === agent) }));
    const shared = cells.filter(cell => cell.copies.length > 0).length > 1;
    const ambiguous = cells.some(cell => cell.copies.length > 1);
    const comparison = !shared ? "One agent" : ambiguous ? "Multiple copies" :
      cells.some(({ agent, copies }) => copies.length && incompleteAgents.has(agent)) ? "Unknown" :
      new Set(rows.map(row => row.file.seen.hash)).size === 1 ? "Same instructions" : "Different instructions";
    return { key, name: rows[0]?.name ?? key, cells, shared, comparison };
  });
  const differences = comparisons.filter(row => row.comparison === "Different instructions").length;
  const shown = comparisons.filter(row => filter === "All" || (filter === "Shared" ? row.shared : row.comparison === "Different instructions"));
  let offset = 0;
  const management = managementGroups.flatMap((label, index) => {
    const count = skills.filter(row => row.management === label).length;
    if (!count) return [];
    const start = offset;
    const percent = count * 100 / skills.length;
    offset += percent;
    const color = `var(${palette[index]})`;
    return [{ label, count, percent, color, stop: `${color} ${start}% ${offset}%` }];
  });
  const git = repositorySummary(props);
  const linked = skills.filter(row => row.management === "Linked");
  const linkedUpdates = linked.filter(row => linkedStatus(row) === "Update available").length;
  const linkedBlocked = linked.filter(row => ["Blocked", "Blocked update"].includes(linkedStatus(row))).length;
  const linkedFailed = linked.filter(row => linkedStatus(row) === "Failed").length;
  const linkedOutdated = linked.filter(row => linkedStatus(row) === "Outdated").length;
  const linkedUnchecked = linked.filter(row => linkedStatus(row) === "Unchecked").length;
  const unconfirmed = linked.filter(row => linkedStatus(row) === "Unconfirmed").length;
  const lastLinked = linked.flatMap(row => row.file.linkedCheck?.success ?? []).sort().at(-1);
  const linkable = skills.filter(row => row.management === "Unlinked" && !row.reason && row.file.installation?.kind === "Unknown origin" &&
    row.file.origin?.state !== "Failed" && row.file.origin?.method !== "Hermes bundle").length;
  const activity = recentActivity(history);
  const selectFilter = (value: typeof filters[number]) => { setFilter(value); setExpanded(false); };
  const action = (label: string, destination: () => void, text: string) => <li key={label}>
    <button onClick={destination}><b>{label}</b><span>{text} ›</span></button>
  </li>;

  if (!sources.length) return <section className="overviewStart">
    <h2>Set up your inventory</h2>
    <p>Add the folders and files you want TAXIS to track.</p>
    <button className="primary" onClick={() => openSources(false)}>Add sources</button>
  </section>;

  return <div className="overview">
    <div className="overviewSummary" aria-label="Workspace summary">
      <button className="summaryCard" onClick={() => openSkills({ label: "Present skill copies", matches: () => true, copies: true })}>
        <span>Skill copies</span><strong>{skills.length}</strong><small>Includes cached copies</small>
      </button>
      <button className="summaryCard" onClick={() => openSkills({ label: "Present skills by name", matches: () => true })}>
        <span>Skill names</span><strong>{byName.size}</strong><small>Copies can share a name</small>
      </button>
      <div className="summaryCard">
        <span>Updates available</span>
        <button className="link" onClick={() => openUpstream("Repositories")}>
          <b>{props.report ? countLabel(git.incoming, "repository", "repositories") : "Check for updates"}</b>
          {git.blocked > 0 && ` · ${git.blocked} blocked`}
        </button>
        <button className="link" onClick={() => openUpstream("Linked")}>
          <b>{linked.length && !lastLinked ? "Check linked copies" : countLabel(linkedUpdates, "linked copy", "linked copies")}</b>
          {linkedBlocked > 0 && ` · ${linkedBlocked} blocked`}
        </button>
        <small>{git.caption}{git.gaps.length > 0 && ` · ${git.gaps.join(" · ")}`}
          {props.report && (git.gaps.length > 0 || props.upstreamFailure) && " · Last known results for checked repositories"}</small>
        {linked.length > 0 && <small>{lastLinked ? `Linked checked ${date(lastLinked)}` : "Linked copies unchecked"}
          {linkedUnchecked > 0 && lastLinked && ` · ${linkedUnchecked} unchecked`}
          {linkedFailed > 0 && ` · ${linkedFailed} failed`}
          {linkedOutdated > 0 && ` · ${linkedOutdated} outdated (last known results in Upstream)`}
          {unconfirmed > 0 && ` · ${unconfirmed} unconfirmed`}</small>}
      </div>
      <button className="summaryCard" onClick={() => openHistory("Local changes")}>
        <span>Local changes</span><strong>{changeGroups}</strong><small>{countLabel(pending, "file")} to inspect</small>
      </button>
    </div>

    <div className="overviewGrid">
      <section aria-labelledby="attention-heading">
        <h2 id="attention-heading">Needs attention</h2>
        <ul className="overviewActions">
          {incomplete > 0 && action(`${countLabel(incomplete, "source")} with incomplete scans`, () => openSources(true), "Review sources")}
          {changeGroups > 0 && action(`${countLabel(changeGroups, "local change")} to inspect`, () => openHistory("Local changes"), "Review changes")}
          {git.incoming > 0 && action(`Updates available for ${countLabel(git.incoming, "repository", "repositories")}`, () => openUpstream("Repositories"), "View Git updates")}
          {linkedUpdates > 0 && action(`Updates available for ${countLabel(linkedUpdates, "linked copy", "linked copies")}`, () => openUpstream("Linked"), "View linked updates")}
          {differences > 0 && action(`${countLabel(differences, "skill name")} with different instructions`, () => {
            selectFilter("Differences"); matrix.current?.focus();
          }, "Compare agents")}
          {linkable > 0 && action(`${countLabel(linkable, "skill copy", "skill copies")} could be linked`, () => openUpstream("Unlinked"), "Optional setup")}
        </ul>
        {!(incomplete || changeGroups || git.incoming || linkedUpdates || differences || linkable) && <p>
          {git.gaps.length || !props.report || linkedUnchecked || linkedFailed || linkedOutdated || linkedBlocked || unconfirmed
            ? "Update status needs a check in Upstream." : "No items to review in the current results."}
        </p>}
      </section>

      <section aria-labelledby="activity-heading">
        <h2 id="activity-heading">Recent activity</h2>
        {activity.length ? <ul className="overviewActions">
          {activity.map((entry, index) => <li key={entry.scan?.id ?? `${entry.time}-${index}`}>
            <button onClick={() => openHistory(entry.scan ? "Scans" : "Activity")}>
              <b>{entry.action}{entry.name && ` · ${entry.name}`}</b><time dateTime={entry.time}>{date(entry.time)}</time>
            </button>
          </li>)}
        </ul> : <p>No activity recorded yet.</p>}
        <button className="link" onClick={() => openHistory("Activity")}>View history ›</button>
      </section>

      <section aria-labelledby="agents-heading">
        <h2 id="agents-heading">Skills by agent</h2>
        {incompleteAgents.size > 0 && <p className="warning">Incomplete coverage. Counts include last known copies.</p>}
        {agents.length ? <ul className="agentBars">{agents.map(agent => {
          const count = byAgent.get(agent)?.length ?? 0;
          return <li key={agent}><button onClick={() => openSkills({ label: `${agent} skill copies`, copies: true,
            matches: row => agentName(row.coverage) === agent })}>
            <span>{agent}{incompleteAgents.has(agent) && <small>Incomplete scan</small>}</span><b>{count}</b>
            <span className="barTrack" aria-hidden="true"><span style={{ width: `${count / largest * 100}%` }} /></span>
          </button></li>;
        })}</ul> : <p>Add a skills source to see its copies here.</p>}
      </section>

      <section aria-labelledby="management-heading">
        <h2 id="management-heading">How skills are managed</h2>
        {management.length ? <div className="managementChart">
          <div className="skillDonut" aria-hidden="true" style={{ backgroundImage: `conic-gradient(${management.map(item => item.stop).join(", ")})` }}><b>{skills.length}</b></div>
          <ul>{management.map(({ label, color, count, percent }) => <li key={label}>
            <button onClick={() => openSkills({ label, copies: true, matches: row => row.management === label })}>
              <i aria-hidden="true" style={{ backgroundColor: color }} /><span>{label}</span><b>{count}</b><span>{percent.toFixed(1)}%</span>
            </button>
          </li>)}</ul>
        </div> : <p>No skill copies to classify.</p>}
      </section>
    </div>

    <section className="agentMatrix" aria-labelledby="matrix-heading">
      <h2 id="matrix-heading" tabIndex={-1} ref={matrix}>Skills across agents</h2>
      {agents.length < 2 ? <p>Add skills sources from another agent to compare instructions.</p> : <>
        <p>Shared names are compared using the exact contents of SKILL.md.</p>
        <div className="tabs" role="group" aria-label="Skills across agents filter">
          {filters.map(value => <button key={value} aria-pressed={filter === value} onClick={() => selectFilter(value)}>{value}</button>)}
        </div>
        {shown.length ? <div className="matrixScroll" tabIndex={0} role="region" aria-label="Skill comparison table">
          <table>
            <thead><tr><th scope="col">Skill name</th>{agents.map(agent => <th scope="col" key={agent}>{agent}</th>)}
              <th scope="col">Instructions</th></tr></thead>
            <tbody>{(expanded ? shown : shown.slice(0, previewSize)).map(({ key, name, cells, comparison }) => <tr key={key}>
              <th scope="row"><button className="link" onClick={() => openSkills({ label: `${name} copies`, copies: true, matches: row => skillName(row) === key })}>{name}</button></th>
              {cells.map(({ agent, copies }) => <td key={agent}>{copies.length ? <button className="link"
                aria-label={`${name} · ${agent} · ${countLabel(copies.length, "copy", "copies")}`}
                onClick={() => openSkills({ label: `${name} · ${agent}`, copies: true,
                  matches: row => skillName(row) === key && agentName(row.coverage) === agent })}>
                {countLabel(copies.length, "copy", "copies")}{incompleteAgents.has(agent) && <small>Last known</small>}
              </button> : incompleteAgents.has(agent) ? "Unknown" : "Not found"}</td>)}
              <td className={comparison === "Different instructions" ? "warning" : undefined}>{comparison}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p>{filter === "Shared" ? "No shared names in the current inventory." : filter === "Differences"
          ? "No confirmed differences in the current inventory." : "No skills in the current inventory."}</p>}
        {shown.length > previewSize && <button className="link matrixExpand" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show preview" : `Show all ${shown.length} names`}
        </button>}
      </>}
    </section>
  </div>;
}
