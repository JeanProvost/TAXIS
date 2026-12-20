import { useEffect, useState } from "react";
import { loadComparison, previewMarkdown, type LocalComparison, type MarkdownPreview } from "./api";
import type { Row } from "./Dashboard";
import { LocalDiff, reveal } from "./ReviewFiles";

export type Replacement = { removed: Row; added: Row };

export function cacheReplacements(rows: Row[]) {
  const candidates = new Map<string, Row[]>();
  for (const row of rows) {
    const { file, coverage } = row;
    if (coverage.issue || Boolean(file.reviewed) === Boolean(file.seen.hash)) continue;
    const root = coverage.source.path.replaceAll("/", "\\") + "\\";
    const path = file.seen.path.replaceAll("/", "\\");
    if (!path.toLowerCase().startsWith(root.toLowerCase())) continue;
    const parts = path.slice(root.length).split("\\");
    const claude = coverage.source.agent === "Claude plugins" && parts[0] === "cache";
    if (!claude && coverage.source.agent !== "Codex cache") continue;
    const [market, plugin, version, ...relative] = claude ? parts.slice(1) : parts;
    if (!market || !plugin || !version || !relative.length || relative.at(-1)?.toLowerCase() !== "skill.md") continue;
    const key = JSON.stringify([coverage.source.agent, root, file.installation?.plugin ?? plugin + "@" + market,
      relative.join("/")].map(value => value.toLowerCase()));
    candidates.set(key, [...candidates.get(key) ?? [], row]);
  }
  const pairs = new Map<string, Replacement>();
  for (const rows of candidates.values()) {
    if (rows.length !== 2) continue;
    const removed = rows.find(row => !row.file.seen.hash);
    const added = rows.find(row => !row.file.reviewed);
    if (!removed || !added || cacheVersion(removed)?.toLowerCase() === cacheVersion(added)?.toLowerCase()) continue;
    const pair = { removed, added };
    pairs.set(removed.file.revision, pair);
    pairs.set(added.file.revision, pair);
  }
  return pairs;
}

export function cacheVersion(row: Row) {
  const offset = row.coverage.source.agent === "Claude plugins" ? 3 : 2;
  return row.file.installation?.version ?? row.file.seen.path.slice(row.coverage.source.path.length + 1).split(/[\\/]/)[offset];
}

type Props = {
  row: Row;
  pair?: Replacement;
  session: string;
  busy: boolean;
  save: (approval: string) => Promise<string | undefined>;
};

export function LocalReview({ row, pair, session, busy, save }: Props) {
  const [opened, setOpened] = useState(false);
  const [comparison, setComparison] = useState<LocalComparison>();
  const [problem, setProblem] = useState<string>();
  const [editing, setEditing] = useState(false);
  const revision = row.file.revision;
  const removed = pair?.removed.file.revision;
  const added = pair?.added.file.revision;
  useEffect(() => {
    if (!opened) return;
    const operation = new AbortController();
    const load = (id: string) => loadComparison(session, id, operation.signal);
    const request = removed && added ? Promise.all([load(removed), load(added)]).then(([old, next]) => ({
      ...next, previous: old.previous, previousPresent: old.previousPresent, previousSource: old.previousSource,
    })) : load(revision);
    request.then(setComparison).catch(error => {
      if (!operation.signal.aborted)
        setProblem(error instanceof Error ? error.message : "Comparison unavailable.");
    });
    return () => operation.abort();
  }, [session, revision, opened, removed, added]);

  if (row.coverage.issue) return null;
  if (!opened) return <button className="secondary" disabled={busy} onClick={() => setOpened(true)}>
    {row.file.pending ? "Open local diff" : "View file text"}
  </button>;
  if (problem) return <p role="alert">{problem}</p>;
  if (!comparison) return <p role="status">Loading local comparison…</p>;

  const { previousPresent, currentPresent, previous, current, previousSource, editRestriction } = comparison;
  if (editing && current !== null)
    return <MarkdownEditor text={current} {...{ revision, session, busy, save }} cancel={() => setEditing(false)} />;
  const before = previousPresent ? previous : current === null ? null : "";
  const after = currentPresent ? current : previous === null ? null : "";
  const evidence = previous === null && previousPresent ? "Previous version unavailable." :
    previousSource ?? (!previousPresent && currentPresent ? "New file" : !currentPresent ? "Removed file" : undefined);
  return <div className="localReview">
    {evidence && <p>{evidence}</p>}
    {currentPresent && current === null && <p>Current text is unavailable. The file may exceed review limits or use another encoding.</p>}
    {current !== null && row.file.pending && !pair && previousPresent && before === after &&
      <p>{row.file.reviewed === row.file.seen.hash ? "The saved text matches the reviewed version." :
        "The readable text matches. File bytes differ."}</p>}
    <LocalDiff before={before} after={after} label={pair ? "Cache replacement diff" : "Local file diff"} />
    {editRestriction ? <p>{editRestriction}</p> : current !== null && !pair &&
      <button className="secondary" disabled={busy} onClick={() => setEditing(true)}>Edit Markdown</button>}
  </div>;
}

function MarkdownEditor({ text, revision, session, busy, save, cancel }: {
  text: string; revision: string; session: string; busy: boolean; save: Props["save"]; cancel: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [preview, setPreview] = useState<MarkdownPreview>();
  const [error, setError] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  async function prepare() {
    setWaiting(true);
    setError(undefined);
    try {
      setPreview(await previewMarkdown(session, revision, draft));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Preview unavailable.");
    } finally {
      setWaiting(false);
    }
  }

  async function commit() {
    if (!preview) return;
    setWaiting(true);
    setError(undefined);
    const problem = await save(preview.approval);
    if (problem) {
      setError(problem);
      setPreview(undefined);
    }
    setWaiting(false);
  }

  return <div className="markdownEditor">
    {error && <p role="alert">{error}</p>}
    {preview ? <>
      <h3>Preview changes before saving</h3>
      <LocalDiff before={preview.before} after={preview.after} label="Markdown edit preview" />
      <div className="reviewActions">
        <button className="primary" disabled={busy || waiting} onClick={() => void commit()}>Save and rescan</button>
        <button className="secondary" disabled={busy || waiting} onClick={() => setPreview(undefined)}>Back to editing</button>
      </div>
    </> : <>
      <label>Markdown text<textarea rows={12} value={draft} maxLength={128 * 1024} disabled={busy || waiting} autoFocus
        onChange={event => setDraft(event.target.value)} /></label>
      <div className="reviewActions">
        <button className="secondary" disabled={busy || waiting} onClick={() => void prepare()}>Preview diff</button>
        <button className="link" disabled={busy || waiting} onClick={cancel}>Cancel edit</button>
      </div>
    </>}
  </div>;
}

export function ReplacementPaths({ pair, selected, select }: { pair: Replacement; selected: string; select: (revision: string) => void }) {
  return <div className="replacementPaths">
    {[pair.removed, pair.added].map((row, index) => <button className="namesake" key={row.file.revision}
      aria-pressed={row.file.revision === selected} onClick={() => select(row.file.revision)}>
      <b>{index === 0 ? "Previous cache path" : "New cache path"} · {cacheVersion(row)}</b>
      <code>{reveal(row.file.seen.path)}</code>
    </button>)}
  </div>;
}
