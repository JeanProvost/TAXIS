import type { Approval, ScanResult, Workspace } from "./api";
import { LinkedReview } from "./LinkedReview";
import { UpdateNotes } from "./UpdateNotes";
import { reveal } from "./ReviewFiles";

type Entry = Workspace["history"][number];
type Check = Entry & { scan: ScanResult };
export const scanTitles = { Inventory: "Local inventory", Registration: "Source registration", Comparison: "Skill comparison", Upstream: "Upstream check" };
const views = ["Local changes", "Patch Notes", "Scans", "Activity"] as const;
export type HistoryView = typeof views[number];

function totals(checks: Check[]) {
  const counts = { skills: 0, flags: 0, gaps: 0, files: 0, classified: 0, verified: 0, candidate: 0, unknown: 0,
    unresolved: 0, added: 0, modified: 0, removed: 0, Complete: 0, Partial: 0, Failed: 0, Skipped: 0 };
  for (const { scan } of checks) {
    counts[scan.status]++;
    counts.skills += scan.skills;
    counts.flags += scan.flags;
    if (scan.completeEvidence === false) counts.gaps++;
    if (scan.inventory) {
      for (const key of ["files", "classified", "verified", "candidate", "unknown", "unresolved", "added", "modified", "removed"] as const)
        counts[key] += scan.inventory[key];
    }
  }
  return counts;
}

function scans(history: Entry[]) {
  const groups = new Map<string, Check[]>();
  for (const entry of history) {
    if (!entry.scan) continue;
    const group = groups.get(entry.scan.id) ?? [];
    group.push({ ...entry, scan: entry.scan });
    groups.set(entry.scan.id, group);
  }
  const earlier = new Map<string, ReturnType<typeof totals>>();
  return [...groups.values()].reverse().map(checks => {
    const first = checks[0];
    if (!first) return null;
    const { kind, id } = first.scan;
    const scope = JSON.stringify([kind, checks.map(item => item.path).sort()]);
    const count = totals(checks);
    const incomplete = count.Failed + count.Partial > 0;
    const previous = incomplete ? undefined : earlier.get(scope);
    if (!incomplete) earlier.set(scope, count);
    function value(key: keyof typeof count) {
      if (!previous || previous[key] === count[key]) return count[key];
      const change = count[key] - previous[key];
      return count[key] + " (" + (change > 0 ? "+" : "") + change + ")";
    }
    return <details className="tracked" key={id}>
      <summary><b>{scanTitles[kind]}</b> · {new Date(first.time).toLocaleString()} · {checks.length} checks
        <span className={incomplete ? "warning" : ""}> · {count.Complete} complete · {count.Partial} partial · {count.Failed} failed · {count.Skipped} skipped</span>
      </summary>
      {previous && <p>Changes in parentheses compare complete scans with the same scope.</p>}
      <p>{value("skills")} skill files
        {kind === "Upstream" && <> · {value("flags")} flags · {value("gaps")} checkouts with evidence gaps</>}
      </p>
      {(kind === "Registration" || kind === "Inventory") && <>
        <p>{value("files")} files · {count.added} added · {count.modified} modified · {count.removed} removed since each source’s last successful scan</p>
        <p>{value("classified")} classified · {value("verified")} verified · {value("candidate")} candidate · {value("unknown")} unknown · {value("unresolved")} failed origins</p>
        {incomplete && <p className="warning">Totals exclude failed sources. Partial sources may omit files.</p>}
      </>}
      {checks.map(({ path, action, hash, scan }) => <div className="tracked" key={path}>
        <b>{scan.status}</b> · {action} · {scan.skills} skills
        {scan.inventory && !scan.inventory.baseline && <> · {scan.inventory.added} added · {scan.inventory.modified} modified · {scan.inventory.removed} removed</>}
        {scan.completeEvidence !== null && (scan.completeEvidence ? " · Complete review evidence" : " · Evidence gap")}
        <code>{path}</code>{hash && <code>{hash}</code>}
      </div>)}
    </details>;
  }).reverse();
}

export function History({ history, session, busy, apply, view, onView }: Pick<Workspace, "history"> & {
  session: string; busy: boolean; apply: (approval: Approval) => void;
  view: HistoryView; onView: (view: HistoryView) => void;
}) {
  return <>
    <div className="tabs" role="group" aria-label="History views">{views.map(name =>
      <button key={name} aria-pressed={view === name} onClick={() => onView(name)}>{name}</button>)}</div>
    {view === "Patch Notes" && <section aria-label={view}>
      {!history.some(entry => entry.notes) && <p>Patch notes appear here after your next verified skill update.</p>}
      {history.map(entry => entry.notes && <details className="tracked" key={entry.time + entry.path}>
        <summary><b>{entry.notes.skills.slice(0, 3).map(skill => reveal(skill.name)).join(", ")}
          {entry.notes.skills.length > 3 && "… "}</b> · {new Date(entry.time).toLocaleString()}</summary>
        <code>{entry.path}</code><code>{entry.hash}</code>
        <UpdateNotes notes={entry.notes} session={session} />
      </details>)}
    </section>}
    {view !== "Local changes" && view !== "Patch Notes" && <section aria-label={view}>{view === "Scans" ? <>
      <p>Historical results only. Fetch again to review current upstream evidence.</p>
      {history.some(entry => entry.scan) ? scans(history) : <p>No scan summaries yet. Earlier records are in Activity.</p>}
    </> : history.length ? history.map((entry, index) => <div className="tracked" key={index}>
      <b>{entry.action}</b> · {new Date(entry.time).toLocaleString()}<code>{entry.path}</code>{entry.hash && <code>{entry.hash}</code>}
      {entry.linkedBackup && <LinkedReview target={{ backup: entry.linkedBackup.id }} {...{ session, busy, apply }} />}
    </div>) : <p>No activity yet.</p>}</section>}
  </>;
}
