import type { Coverage, UpstreamReport } from "./api";
import type { Row } from "./Dashboard";
import type { ManagedSkill } from "./Upstream";

export type Metric = { label: string; matches: (row: ManagedSkill) => boolean; copies?: boolean };

export const skillName = (row: Row) => row.name.toLowerCase();
export const skillPath = (row: Row) => row.file.seen.path.replaceAll("\\", "/").toLowerCase();

export function presentSkills(rows: Row[]) {
  const copies = new Map<string, Row>();
  for (const row of rows) {
    if (row.category !== "Skills" || !row.file.seen.hash) continue;
    const key = skillPath(row);
    const existing = copies.get(key);
    if (!existing || (row.coverage.success ?? "") > (existing.coverage.success ?? "")) copies.set(key, row);
  }
  return [...copies.values()];
}

function comparison({ file, coverage }: Row) {
  const result = file.compared;
  if (!result) return "Unattempted";
  if (result.success && (coverage.issue || coverage.skippedLinks || result.hash !== file.seen.hash)) return "Stale";
  if (result.issue || !result.success) return "Failed";
  return "Successful";
}

const metrics: Metric[] = [
  { label: "Classified", matches: row => row.file.classified },
  { label: "Unclassified", matches: row => !row.file.classified },
  ...["Verified", "Candidate", "Unknown", "Failed"].map(state => ({
    label: state + " origin", matches: (row: Row) => (row.file.mapping?.state ?? "Unknown") === state
  })),
  ...["Successful", "Failed", "Stale", "Unattempted"].map(state => ({
    label: state + " comparisons", matches: (row: Row) => comparison(row) === state
  }))
];

type Props = {
  skills: ManagedSkill[];
  sources: Coverage[];
  report?: UpstreamReport;
  choose: (metric: Metric) => void;
};

export function SkillCoverage({ skills, sources, report, choose }: Props) {
  const roots = sources.filter(item => item.source.kind === "Skills" && !item.optionalMissing);
  const incomplete = roots.filter(item => item.issue || item.skippedLinks);
  const incoming = report?.reviews.filter(item => item.repository?.behind) ?? [];
  const complete = incoming.filter(item => item.repository?.completeEvidence).length;
  function button(metric: Metric) {
    const count = skills.filter(metric.matches).length;
    return <button className="link" key={metric.label} disabled={!count} onClick={() => choose(metric)}>
      {metric.label} · {count}{skills.length > 0 && " (" + (100 * count / skills.length).toFixed(1) + "%)"}
    </button>;
  }
  return <details className="metrics">
    <summary>Skill coverage · {skills.length} files · {skills.filter(row => row.file.classified).length} classified</summary>
    {incomplete.length > 0 && <p className="warning">Partial inventory · {incomplete.length} sources incomplete. Counts include last known files.</p>}
    <p>Each installation counts separately. Comparisons refer to the last checked SKILL.md hash. Git checkouts are assessed separately.</p>
    <div className="metricGrid">{metrics.map(button)}</div>
    <h3>Installation types</h3>
    <div className="metricGrid">{[...new Set(skills.map(row => row.file.installation?.kind ?? "Unclassified"))].sort()
      .map(kind => button({ label: kind, matches: row => (row.file.installation?.kind ?? "Unclassified") === kind }))}</div>
    <h3>Agents</h3>
    <div className="metricGrid">{[...new Set(roots.map(root => root.source.agent))].sort()
      .map(agent => button({ label: agent, matches: row => row.coverage.source.agent === agent }))}</div>
    <h3>Sources</h3>
    {roots.map(root => <div className="tracked" key={root.source.path}>
      {button({ label: root.source.agent + " · " + root.source.path, matches: row => row.coverage.source.path === root.source.path })}
      Last attempt {new Date(root.attempt).toLocaleString()} · Last success {root.success ? new Date(root.success).toLocaleString() : "never"}
      {(root.issue || root.skippedLinks > 0) && <span className="warning"> · Incomplete</span>}
    </div>)}
    <h3>Upstream review evidence</h3>
    <p>{!report ? "No active checkout report." : incoming.length
      ? complete + " of " + incoming.length + " incoming checkouts have complete evidence."
      : "No incoming changes reported."}
      {report && " " + report.reviews.filter(item => item.state === "Failed").length + " failed checks · " + report.errors.length + " scope notices."}</p>
  </details>;
}
