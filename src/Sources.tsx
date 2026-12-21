import { useEffect, useRef, useState } from "react";
import type { Action, Coverage, Source } from "./api";

type Props = {
  suggestions: Source[];
  sources: Coverage[];
  busy: boolean;
  saveSnapshots: boolean;
  run: (action: Action) => void;
  incompleteOnly?: boolean;
  clearFilter?: () => void;
};

export function Sources({ suggestions, sources, busy, run, saveSnapshots, incompleteOnly, clearFilter }: Props) {
  const [chosen, choose] = useState<string[]>([]);
  const [kind, setKind] = useState<Source["kind"]>("Instruction");
  const [path, setPath] = useState("");
  const trackedSources = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (incompleteOnly) trackedSources.current?.focus(); }, [incompleteOnly]);
  const options = suggestions.filter(item => !sources.some(row => row.source.path === item.path));
  const selected = options.filter(item => chosen.includes(item.path));
  return <div className="sourceGrid">
    <section>
      <h2>{sources.length ? "Add sources" : "Choose your first sources"}</h2>
      <p>Scan locally to establish a baseline. Scanning leaves your files unchanged.</p>
      {options.map(item =>
        <label className="choice" key={item.path}>
          <input type="checkbox" disabled={busy} checked={chosen.includes(item.path)}
            onChange={event => choose(event.target.checked ? [...chosen, item.path] : chosen.filter(key => key !== item.path))} />
          <span><b>{item.agent}</b><small>{item.path}</small></span>
        </label>
      )}
      {options.length > 0 && <button className="primary" disabled={!selected.length || busy}
        onClick={() => run({ path: "sources", sources: selected })}>Scan selected ({selected.length})</button>}
    </section>
    <div>
      <form onSubmit={event => {
        event.preventDefault();
        run({ path: "sources", sources: [{ path: path.trim(), kind }] });
      }}>
        <h2>Custom source</h2>
        <p>Enter an absolute path inside your Windows user folder. Linked paths are excluded.</p>
        <label>Source type<select value={kind} onChange={event => setKind(event.target.value as Source["kind"])}>
          <option value="Instruction">Markdown file</option>
          <option value="Project">Project folder · instructions and lessons</option>
          <option value="Skills">Skills folder · recursive</option>
        </select></label>
        <label>Local path<input required value={path} onChange={event => setPath(event.target.value)}
          placeholder={kind === "Instruction" ? "C:\\Users\\…\\SOUL.md" : "C:\\Users\\…\\project"} /></label>
        <button disabled={busy || !path.trim()} className="secondary">Add and scan</button>
      </form>
      <section>
        <h2>Local diff history</h2>
        <p>TAXIS can keep one reviewed copy of eligible text per file on this computer. Copies are saved starting with the next local scan or review.</p>
        <label className="choice">
          <input type="checkbox" checked={saveSnapshots} disabled={busy} onChange={event => {
            const enabled = event.target.checked;
            if (enabled || confirm("Turn off reviewed snapshots and delete the copies TAXIS has stored?"))
              run({ path: "snapshots", enabled });
          }} />
          <span>Keep reviewed text snapshots</span>
        </label>
      </section>
      {sources.length > 0 && <section>
        <h2 ref={trackedSources} tabIndex={-1}>Tracked sources</h2>
        {incompleteOnly && <p>Sources with incomplete scans · <button className="link" onClick={clearFilter}>Show all sources</button></p>}
        {sources.filter(row => !incompleteOnly || (!row.optionalMissing && (row.issue || row.skippedLinks)))
          .map(({ source, issue, success, files, skippedLinks, links, optionalMissing }) =>
          <div className="tracked" key={source.path}>
            <b>{source.agent}</b> · {files.filter(file => file.seen.hash).length} files
            <small>{source.path}</small>
            {issue && <span className="warning">{issue} · </span>}
            {skippedLinks > 0 && <span className="warning">{skippedLinks} linked paths skipped · </span>}
            {links?.map(link => <code key={link.path}>{link.path} → {link.target ?? "Target unavailable"}</code>)}
            {optionalMissing ? "Optional location absent" :
              success ? "Last success " + new Date(success).toLocaleString() : "No successful scan"}
            <button className="link" aria-label={`Stop tracking ${source.path}`} disabled={busy} onClick={() => {
              if (confirm("Stop tracking " + source.path + "? Its baseline will be removed. History and source files will remain."))
                run({ path: "forget", sourcePath: source.path });
            }}>Stop tracking</button>
          </div>
        )}
      </section>}
    </div>
  </div>;
}
