import { useRef, useState } from "react";
import { previewLinked, type Approval, type LinkedPreview, type LinkedTarget } from "./api";
import { reveal } from "./ReviewFiles";
import "./approval.css";

export function LinkedReview({ target, session, apply, busy }: {
  target: LinkedTarget; session: string; apply: (approval: Approval) => void; busy: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<LinkedPreview>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmed, setConfirmed] = useState(false);
  const [openFile, setOpenFile] = useState<string>();
  const restore = "backup" in target;
  async function open() {
    setError(undefined);
    setConfirmed(false);
    setOpenFile(undefined);
    setLoading(true);
    dialog.current?.showModal();
    try {
      setPreview(await previewLinked(session, target));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Review unavailable.");
    } finally {
      setLoading(false);
    }
  }
  const added = preview?.files.filter(file => file.before === null).length ?? 0;
  const removed = preview?.files.filter(file => file.after === null).length ?? 0;
  const edited = (preview?.files.length ?? 0) - added - removed;
  return <>
    <button className="secondary" disabled={busy || loading} onClick={open}>{restore ? "Restore backup" : "Review changes"}</button>
    <dialog className="approval" ref={dialog} aria-label={restore ? "Review backup restore" : "Review linked skill"}
      onClose={() => setPreview(undefined)}>
      <div className="ruleHead"><h2>{restore ? "Review backup restore" : "Review linked skill"}</h2>
        <button className="secondary" onClick={() => dialog.current?.close()}>Cancel</button></div>
      {loading && <p role="status">Preparing file review…</p>}
      {error && <p role="alert">{error}</p>}
      {preview && <>
        <code>{preview.path}</code>
        <p>Changes apply to this skill folder. A verified backup is saved before replacement.</p>
        {preview.replacement && <p className="warning">This installation has no verified source baseline. Review which files will be replaced or deleted.</p>}
        <details><summary>Source and revision</summary><code>{preview.link.repository} · {preview.link.relativePath}</code>
          <code>Commit {preview.commit}</code><code>Tree {preview.tree}</code></details>
        <p>{added} files added · {edited} files edited · {removed} files deleted</p>
        {preview.outsideReferences.length > 0 && <details open><summary>Possible references outside this folder</summary>
          <p>Review these paths before replacing the skill. The update only includes files inside the selected folder.</p>
          {preview.outsideReferences.map(reference => <code key={reference}>{reference}</code>)}
        </details>}
        {preview.files.map(file => <div key={file.path}>
          <button className="link excerpt" aria-expanded={openFile === file.path}
            onClick={() => setOpenFile(openFile === file.path ? undefined : file.path)}>
            {file.before === null ? "Add" : file.after === null ? "Delete" : "Edit"} · {reveal(file.path)}
          </button>
          {openFile === file.path && <>
            <code>Installed {file.beforeSize === null ? "absent" : `${file.beforeSize} bytes · ${file.before}`}</code>
            <code>Proposed {file.afterSize === null ? "absent" : `${file.afterSize} bytes · ${file.after}`}</code>
            {file.patch === null ? <p>Binary or non-UTF-8 content</p> : file.patch && <pre>{reveal(file.patch)}</pre>}
          </>}
        </div>)}
        {preview.blocked && <p role="alert" className="warning">{preview.blocked}</p>}
        {preview.approval && <>
          <label className="choice"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            I reviewed the files and approve replacement of this folder.</label>
          <button className="primary" disabled={!confirmed || busy} onClick={() => {
            if (!preview.approval) return;
            dialog.current?.close();
            apply({ action: "linked/apply", approval: preview.approval, flagsAcknowledged: confirmed });
          }}>{restore ? "Restore reviewed backup" : preview.replacement ? "Replace with reviewed version" : "Update linked skill"}</button>
        </>}
      </>}
    </dialog>
  </>;
}
