import { useRef, useState } from "react";
import { EvidenceGroups, Impact } from "./Evidence";
import { ReviewFiles, reveal, type Position, type Viewed } from "./ReviewFiles";
import { previewRules, type Approval, type Review, type RulePreview } from "./api";
import "./approval.css";

function diff(before: string, after: string) {
  const old = before.split("\n");
  const next = after.split("\n");
  let start = 0;
  while (start < old.length && old[start] === next[start]) start++;
  let end = 0;
  while (end < Math.min(old.length, next.length) - start && old.at(-end - 1) === next.at(-end - 1)) end++;
  return [
    ...old.slice(start, old.length - end).map(line => "-" + line),
    ...next.slice(start, next.length - end).map(line => "+" + line),
  ].join("\n");
}

function Patch({ text }: { text: string }) {
  return <pre>{text.split("\n").map((line, index) =>
    <span key={index} className={line.startsWith("+") ? "addition" : line.startsWith("-") ? "deletion" : ""}>
      {reveal(line)}{"\n"}
    </span>)}</pre>;
}

type Props = { busy: boolean; apply: (approval: Approval) => void } &
  { session: string } & ({ item?: never; viewed?: never } | { item: Review; viewed: Viewed });

export function ApprovalDialog({ session, item, viewed, busy, apply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<RulePreview>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [acknowledged, acknowledge] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [position, setPosition] = useState<Position>();
  const viewer = useRef<HTMLDivElement>(null);
  const repo = item?.repository;
  const approval = item?.approval ?? preview?.approval;
  const changed = preview?.targets.some(target => target.from !== target.to);
  function show(next: Position) {
    setPosition(next);
    viewer.current?.scrollIntoView({ block: "start" });
  }
  async function open() {
    setConfirmed(false);
    acknowledge(false);
    setError(undefined);
    if (!item) {
      setLoading(true);
      try {
        setPreview(await previewRules(session));
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : "Preview unavailable");
        return;
      } finally {
        setLoading(false);
      }
    }
    setPosition({ file: 0 });
    dialog.current?.showModal();
    if (dialog.current) dialog.current.scrollTop = 0;
  }
  return <>
    <button className="primary reviewChange" disabled={busy || loading} onClick={open}>
      {loading ? "Preparing preview…" : item ? "Review changes" : "Preview installation"}
    </button>
    {error && <p role="alert">{error}</p>}
    <dialog className="approval" ref={dialog} aria-label="Confirm changes" onClose={() => { setPreview(undefined); setPosition(undefined); }}>
      <div className="ruleHead">
        <h2>{item ? "Update " + item.name : "Install shared rules"}</h2>
        <button className="secondary" onClick={() => dialog.current?.close()}>Cancel</button>
      </div>
      {item && repo && <>
        <small>{item.agents.join(" / ")} · {repo.branch}</small>
        <code>{item.path}</code><code>{repo.remote}</code>
        <p>{repo.skills.map(skill => skill.name).join(" · ")}</p>
        <small>Installed → reviewed</small>
        <code>{repo.currentSha} → {repo.upstreamSha}</code>
        <p>Approval rechecks the remote and fast-forwards this checkout only. Rollback is manual.</p>
        {position && <>
          <Impact repo={repo} agents={item.agents} show={show} />
          <EvidenceGroups repo={repo} show={show} />
          <div ref={viewer}><ReviewFiles key={JSON.stringify(position)} session={session} repo={repo} start={position} viewed={viewed} /></div>
        </>}
        {repo.flags.length > 0 && <>
          <label className="choice"><input type="checkbox" checked={acknowledged}
            onChange={event => acknowledge(event.target.checked)} />I reviewed the flagged lines.</label>
        </>}
      </>}
      {preview && <>
        <small>Source · {preview.sourcePath}</small>
        <code>{preview.sourceHash}</code>
        <p>Only the managed blocks will be replaced. Personal text stays in place. Each destination is verified separately.</p>
        {preview.targets.map(target => <div key={target.path}>
          <h3>{target.agent}</h3><code>{target.path}</code>
          {target.overridePresent && <p className="warning">AGENTS.override.md may take precedence over this file.</p>}
          {target.from === target.to ? <p>Already current</p> : <>
            <code>{target.from} → {target.to}</code>
            <Patch text={diff(target.before, target.after)} />
          </>}
        </div>)}
      </>}
      {(item || changed) && <label className="choice"><input type="checkbox" checked={confirmed}
        onChange={event => setConfirmed(event.target.checked)} />I approve these exact changes.</label>}
      <button className="primary" disabled={busy || !approval || !confirmed || (!!repo?.flags.length && !acknowledged)}
        onClick={() => {
          if (!approval) return;
          dialog.current?.close();
          apply({ action: item ? "update" : "rules/install", approval, flagsAcknowledged: acknowledged });
        }}>{item ? "Pull & update" : "Install rules"}</button>
    </dialog>
  </>;
}
