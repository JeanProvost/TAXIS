import { useEffect, useRef, useState } from "react";
import { loadPage, type Review, type ReviewPage } from "./api";

export type Position = { file: number; page?: number; line?: number; lines?: number[] };
export type Viewed = { pages: ReadonlySet<string>; add: (key: string) => void };

const statuses: Record<string, string> = { A: "Added", D: "Deleted", M: "Modified", T: "Type changed" };

// Control and formatting characters can hide or reorder text, so the review spells them out.
export const reveal = (text: string) => text.replaceAll("\r", "␍").replace(/[^\P{C}\t\n]/gu, character =>
  `<U+${character.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}>`);

type DiffRow = Pick<ReviewPage["rows"][number], "text" | "line" | "change"> & {
  previous?: number | null; continued?: boolean; omitted?: number; noNewline?: boolean;
};

function DiffRows({ rows, line, matches }: { rows: DiffRow[]; line?: number; matches?: number[] }) {
  return rows.map((row, index) => {
    if (row.omitted) return <span key={index} className="diffOmitted">… {row.omitted} unchanged lines</span>;
    const text = reveal(row.text);
    const added = row.change === "Added";
    return <span key={index} className={added ? "addition" : row.change === "Removed" ? "deletion" : ""}>
      {row.previous !== undefined && <i>{row.previous}</i>}
      <i>{row.continued ? "↪" : row.line}</i>
      {row.previous !== undefined && <span className="diffSign">{added ? "+" : row.change === "Removed" ? "−" : " "}</span>}
      {row.line !== null && added && (row.line === line || matches?.includes(row.line))
        ? <mark data-current={row.line === line || undefined}>{text}</mark> : text}
      {row.noNewline && <span className="diffNote"> ⟨no final newline⟩</span>}{"\n"}
    </span>;
  });
}

function textRows(before: string, after: string) {
  const oldLines = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newLines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let oldIndex = 0;
  let newIndex = 0;
  const rows: DiffRow[] = [];
  function append(change: DiffRow["change"]) {
    const previous = change === "Added" ? null : ++oldIndex;
    const line = change === "Removed" ? null : ++newIndex;
    // Each caller consumes only lines within its current comparison range.
    const raw = line === null ? oldLines[oldIndex - 1]! : newLines[newIndex - 1]!;
    const noNewline = !raw.endsWith("\n");
    rows.push({ change, previous, line, text: noNewline ? raw : raw.slice(0, -1), noNewline });
  }

  while (oldIndex < oldLines.length && newIndex < newLines.length && oldLines[oldIndex] === newLines[newIndex])
    append("");
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > oldIndex && newEnd > newIndex && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--; newEnd--;
  }

  const oldStart = oldIndex;
  const newStart = newIndex;
  const width = newEnd - newStart + 1;
  const cells = (oldEnd - oldStart + 1) * width;
  const block = oldEnd > oldStart && newEnd > newStart && cells > 1_000_000;
  if (!block && oldEnd > oldStart && newEnd > newStart) {
    const shared = new Uint16Array(cells);
    for (let old = oldEnd - 1; old >= oldStart; old--) {
      for (let next = newEnd - 1; next >= newStart; next--) {
        const cell = (old - oldStart) * width + next - newStart;
        shared[cell] = oldLines[old] === newLines[next] ? 1 + shared[cell + width + 1]!
          : Math.max(shared[cell + width]!, shared[cell + 1]!);
      }
    }
    while (oldIndex < oldEnd && newIndex < newEnd) {
      const cell = (oldIndex - oldStart) * width + newIndex - newStart;
      if (oldLines[oldIndex] === newLines[newIndex]) append("");
      else append(shared[cell + width]! >= shared[cell + 1]! ? "Removed" : "Added");
    }
  }
  while (oldIndex < oldEnd) append("Removed");
  while (newIndex < newEnd) append("Added");
  while (oldIndex < oldLines.length) append("");
  return { rows, block };
}

function withContext(rows: DiffRow[]) {
  const shown: DiffRow[] = [];
  for (let start = 0; start < rows.length;) {
    const row = rows[start]!;
    if (row.change) {
      shown.push(row);
      start++;
      continue;
    }
    let stop = start + 1;
    while (stop < rows.length && !rows[stop]!.change) stop++;
    const from = start === 0 ? start : Math.min(start + 3, stop);
    const to = stop === rows.length ? stop : Math.max(from, stop - 3);
    shown.push(...rows.slice(start, from));
    if (from < to) shown.push({ text: "", line: null, change: "", omitted: to - from });
    shown.push(...rows.slice(to, stop));
    start = stop;
  }
  return shown;
}

export function LocalDiff({ before, after, label }: { before: string | null; after: string | null; label: string }) {
  const [full, setFull] = useState(false);
  if (before === null && after === null) return null;
  const textOnly = before === null || after === null || before === after;
  const { rows, block } = textOnly ? { rows: textRows("", after ?? before ?? "").rows.map(row => ({
    ...row, previous: undefined, change: "" as const,
  })), block: false } : textRows(before, after);
  if (!rows.length) return <p>The file is empty.</p>;
  const shown = full || textOnly ? rows : withContext(rows);
  return <div className="localDiff">
    {!textOnly && <p>Previous line · current line</p>}
    {block && <p>Large replacement shown as a single block.</p>}
    <pre tabIndex={0} aria-label={label}><DiffRows rows={shown} /></pre>
    {!textOnly && (full || shown.some(row => row.omitted)) &&
      <button className="link" onClick={() => setFull(!full)}>{full ? "Show changed lines with context" : "Show all lines"}</button>}
  </div>;
}

type Props = {
  session: string;
  repo: NonNullable<Review["repository"]>;
  start: Position;
  viewed: Viewed;
};

export function ReviewFiles({ session, repo, start, viewed }: Props) {
  const [position, setPosition] = useState(start);
  const [content, setContent] = useState<ReviewPage>();
  const [error, setError] = useState<string>();
  const lines = useRef<HTMLPreElement>(null);
  const { artifact } = repo;
  const files = repo.files ?? [];
  const file = files[position.file];
  useEffect(() => {
    if (!artifact) return;
    const operation = new AbortController();
    setContent(undefined);
    setError(undefined);
    const { lines: _, ...place } = position;
    loadPage(session, { artifact, ...place }, operation.signal).then(result => {
      setContent(result);
      viewed.add(`${position.file}:${result.page}`);
    }).catch(problem => {
      if (!operation.signal.aborted) setError(problem instanceof Error ? problem.message : "Page unavailable");
    });
    return () => operation.abort();
  }, [session, artifact, position]);
  useEffect(() => {
    if (!lines.current || !content) return;
    lines.current.scrollTop = 0;
    lines.current.querySelector("[data-current]")?.scrollIntoView({ block: "center" });
  }, [content, position.line]);
  if (!file) return <p>No changed files.</p>;
  const page = content?.page ?? position.page ?? 0;
  const total = files.reduce((sum, item) => sum + item.pages, 0);
  const previous = page > 0 ? { file: position.file, page: page - 1 }
    : position.file > 0 ? { file: position.file - 1, page: (files[position.file - 1]?.pages ?? 1) - 1 } : undefined;
  const next = page + 1 < file.pages ? { file: position.file, page: page + 1 }
    : position.file + 1 < files.length ? { file: position.file + 1, page: 0 } : undefined;
  const flagged = position.lines?.indexOf(position.line ?? -1) ?? -1;
  const step = (offset: number) => setPosition({ file: position.file, line: position.lines?.[flagged + offset], lines: position.lines });
  return <div className="reviewFiles">
    <label>Changed file<select value={position.file} onChange={event => setPosition({ file: Number(event.target.value) })}>
      {files.map((item, index) => <option key={item.path} value={index}>
        {reveal(item.path)} · {statuses[item.status] ?? item.status}{item.kind !== "Text" && ` · ${item.kind}`}
      </option>)}
    </select></label>
    <div className="pager">
      <button className="secondary" disabled={!content || !previous} onClick={() => previous && setPosition(previous)}>Previous</button>
      <span>File {position.file + 1} of {files.length} · page {page + 1} of {file.pages}</span>
      <button className="secondary" disabled={!content || !next} onClick={() => next && setPosition(next)}>Next</button>
    </div>
    {position.lines && position.line !== undefined && <div className="pager">
      <button className="secondary" disabled={!content || flagged <= 0} onClick={() => step(-1)}>Previous match</button>
      <span>Flagged line {flagged + 1} of {position.lines.length}</span>
      <button className="secondary" disabled={!content || flagged + 1 >= position.lines.length} onClick={() => step(1)}>Next match</button>
    </div>}
    <p>Opened {viewed.pages.size} of {total} pages.</p>
    {file.kind !== "Text" && <p className="warning">This change can’t be shown completely as text. Check it in the repository.</p>}
    {file.oldMode !== file.newMode && file.status !== "A" && file.status !== "D" &&
      <p className="warning">File mode changed from {file.oldMode} to {file.newMode}.</p>}
    {error && <p role="alert">{error}</p>}
    {!content && !error && <p role="status">Loading page…</p>}
    {content && <pre ref={lines} tabIndex={0} aria-label={`Diff of ${file.path}, page ${page + 1}`}>
      <DiffRows rows={content.rows} line={position.line} matches={position.lines} />
    </pre>}
    <code>{content && `${content.base} → ${content.target}`}</code>
    <code>{content && `Diff SHA-256 ${content.digest}`}</code>
  </div>;
}
