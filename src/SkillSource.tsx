import { useEffect, useState } from "react";
import { loadComparison, type Action } from "./api";
import type { Row } from "./Dashboard";
import { skillGuide } from "./skillGuide";
import { reveal } from "./ReviewFiles";

export function SkillGuide({ revision, session }: { revision: string; session: string }) {
  const [guide, setGuide] = useState<ReturnType<typeof skillGuide> | null>();
  useEffect(() => {
    const operation = new AbortController();
    loadComparison(session, revision, operation.signal).then(({ current }) => {
      setGuide(current === null ? null : skillGuide(current));
    }).catch(() => {
      if (!operation.signal.aborted) setGuide(null);
    });
    return () => operation.abort();
  }, [revision, session]);

  if (guide === undefined) return <p role="status">Loading skill details…</p>;
  if (!guide) return <p>Skill text unavailable. Check the file or scan again.</p>;
  return <>
    <p>{reveal(guide.description || "No description provided.")}</p>
    {guide.commands.length > 0 && <>
      <small>Core commands</small>
      <dl className="commands">
        {guide.commands.map(([command, purpose]) => <div key={command}>
          <dt><code>{reveal(command)}</code></dt>
          {purpose && <dd>{reveal(purpose)}</dd>}
        </div>)}
      </dl>
    </>}
  </>;
}

const states = {
  Verified: "Source verified",
  Candidate: "Source candidate",
  Unknown: "Source unknown",
  Failed: "Source check failed",
};

type Props = {
  row: Row;
  namesakes: Row[];
  select: (revision: string) => void;
  run: (action: Action) => void;
  busy: boolean;
};

export function SkillSource({ row: { file, coverage }, namesakes, select, run, busy }: Props) {
  const { mapping, link, compared, seen } = file;
  const [repository, setRepository] = useState(link?.repository ?? mapping?.repository ?? "");
  const [folder, setFolder] = useState(link?.relativePath ?? mapping?.relativePath ?? "");
  const checkout = mapping?.method === "Git checkout" && mapping.state !== "Unknown";
  const target = mapping?.comparable ? mapping.repository : null;
  return <>
    <small>Source evidence</small>
    <h3>{mapping ? states[mapping.state] : "Source not resolved"}</h3>
    {mapping ? <>
      <p>{mapping.method !== "None" && `${mapping.method} · `}{mapping.evidence}</p>
      {mapping.repository && <code>{mapping.repository}{mapping.relativePath && ` · ${mapping.relativePath}`}</code>}
      {mapping.revision && <code>Commit {mapping.revision.slice(0, 10)}</code>}
    </> : <p>Scan locally to look for origin records.</p>}
    {compared && <>
      <h3>Upstream comparison</h3>
      {compared.issue && <p className="warning">{compared.issue} Last attempt {new Date(compared.attempt).toLocaleString()}.</p>}
      {compared.success ? <>
        <p>{compared.outcome}{compared.changed > 0 && ` · ${compared.changed} file${compared.changed === 1 ? "" : "s"} differ`}<br />
          Default branch at {compared.commit?.slice(0, 10)} · {new Date(compared.success).toLocaleString()}</p>
        {compared.hash !== seen.hash && <p className="warning">SKILL.md changed after this comparison.</p>}
        {compared.files && compared.files.length > 0 && <details><summary>Differing files</summary>
          {compared.files.map(name => <code key={name}>{name}</code>)}
          {compared.changed > compared.files.length && <p>{compared.changed - compared.files.length} more</p>}
        </details>}
      </> : <p>No successful comparison yet.</p>}
    </>}
    {target && <>
      <button className="secondary" disabled={busy || !!coverage.issue}
        onClick={() => run({ path: "compare", selected: [{ path: seen.path, remote: target }] })}>Compare with upstream</button>
      <p>Contacts {URL.parse(target)?.host || target}. Compares file hashes only. Nothing is installed.</p>
    </>}
    <p>{file.installation?.kind === "Project repository" ? "Read-only. TAXIS doesn’t compare or update project repositories."
      : checkout ? "Git checkouts are compared on the Upstream page. Updates need a complete review and your approval."
      : link ? "Check this source on Upstream to see the available update method." : "Link a source to check this copy from Upstream."}</p>
    {!checkout && <details className="sourceLink">
      <summary>{link ? "Change source link" : "Link a source"}</summary>
      <form onSubmit={event => {
        event.preventDefault();
        run({ path: "link", link: { path: seen.path, repository: repository.trim(), relativePath: folder.trim() } });
      }}>
        <label>Repository address<input required type="url" value={repository} placeholder="https://github.com/owner/repository"
          onChange={event => setRepository(event.target.value)} /></label>
        <label>Skill folder in the repository<input required value={folder} placeholder="skills/example"
          onChange={event => setFolder(event.target.value)} /></label>
        <p>Saving doesn’t contact the repository. Use . for a skill at the repository root.</p>
        <button className="secondary" disabled={busy || !!coverage.issue || !repository.trim() || !folder.trim()}>Save link</button>
        {link && <button type="button" className="link" disabled={busy || !!coverage.issue}
          onClick={() => run({ path: "link", link: { path: seen.path } })}>Remove link</button>}
      </form>
      {!link && <button type="button" className="link" disabled={busy || !!coverage.issue}
        onClick={() => run({ path: "link", link: { path: seen.path, localOnly: !file.localOnly } })}>
        {file.localOnly ? "Clear local-only status" : "Mark local-only"}
      </button>}
    </details>}
    {namesakes.length > 1 && <>
      <h3>Files named {namesakes[0]?.name}</h3>
      <p>A shared name doesn’t prove a shared source. Each file keeps its own baseline.</p>
      {namesakes.map(item => <button className="namesake" key={item.file.revision} aria-pressed={item.file === file}
        onClick={() => select(item.file.revision)}>
        <b>{item.coverage.source.agent}</b>{item.file.installation?.version && ` · ${item.file.installation.version}`}
        {item.file.mapping && ` · ${states[item.file.mapping.state]}`}
        {item.file !== file && ` · ${item.file.seen.hash === seen.hash ? "Same SKILL.md" : "Different SKILL.md"}`}
        {(item.file.pending || item.coverage.issue) && <span className="warning"> · Needs review</span>}
        <code>{item.file.seen.path}</code>
      </button>)}
    </>}
  </>;
}
