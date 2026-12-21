import { useState } from "react";
import { explainNotes, type PatchNotes } from "./api";
import { reveal } from "./ReviewFiles";
import { skillGuide } from "./skillGuide";

type Skill = PatchNotes["skills"][number];

function Explanation({ evidence, session }: { evidence: string; session: string }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof explainNotes>>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    setError("");
    try {
      setResult(await explainNotes(session, evidence));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Explanation unavailable.");
    } finally {
      setBusy(false);
    }
  }
  if (result) return <aside>
    <b>AI interpretation · verify against the source</b>
    <p>{reveal(result.summary)}</p><code>{reveal(result.source)}</code>
  </aside>;
  return <details>
    <summary>Explain with AI</summary>
    <p>Review these excerpts for sensitive information. Sending shares them with OpenAI (GPT-5.4 mini)
      once and may incur API charges. The explanation lasts until you leave this view.</p>
    <pre>{evidence}</pre>
    <button disabled={busy} onClick={send}>{busy ? "Explaining…" : "Send excerpts to OpenAI"}</button>
    {error && <p role="alert">{error}</p>}
  </details>;
}

function highlight(skill: Skill) {
  if (skill.change === "Removed") return "This skill was removed. Check workflows that still reference it.";
  if (skill.change === "Moved" || skill.change === "ProbableMove")
    return "Check saved paths and references to this skill.";
  const description = skill.added.find(line => /^description:\s+["']?\p{L}/iu.test(line));
  if (description) return "Updated purpose · " + description.replace(/^description:\s+/i, "");
  const instruction = skill.added.find(line => /^(?:[-*] )?(use|run|when|you can|supports?|try|ask|now)\b/i.test(line));
  if (instruction) return "Updated guidance · " + instruction.replace(/^[-*] /, "");
  const heading = skill.added.find(line => /^#{1,4} +\S/.test(line));
  if (heading) return "Updated section · " + heading.replace(/^#+ +/, "");
  if (skill.added.length || skill.removed.length) return "The skill instructions changed. Compare the excerpts below.";
  const script = skill.paths.find(path => /\.(py|[cm]?js|ts|sh|ps1|bat|cmd|rb|pl|go|rs)$/i.test(path));
  if (script) return `Script changed · ${script}. Check its inputs and output before using it in automation.`;
  if (skill.files === skill.paths.length && skill.paths.every(path => /\.(md|txt|rst)$/i.test(path)))
    return "Only text files changed. No new capability confirmed.";
  return "Review the changed files before relying on new behavior.";
}

function SkillChanges({ skill, session }: { skill: Skill; session: string }) {
  const { name, paths, files, added, removed } = skill;
  const commands = skillGuide(added.filter(line => !/\b(?:never|avoid|deprecated|removed|obsolete|do not|don't)\b/i.test(line))
    .join("\n")).commands.filter(([command]) => !removed.some(line => line.includes(command)));
  const evidence = [...added.map(line => "Added: " + line), ...removed.map(line => "Removed: " + line)]
    .map(reveal).join("\n");
  return <article className="tracked">
    <b>{reveal(name)}</b> · {skill.change === "ProbableMove" ? "Possible move" : skill.change}
    <p>{reveal(highlight(skill))}</p>
    {skill.permissionsChanged &&
      <p className="warning">Tool permissions changed. Review allowed tools before use.</p>}
    {skill.permissionsChanged == null && [...added, ...removed].some(line =>
      /^(dis)?allowed-tools:/i.test(line) && added.includes(line) !== removed.includes(line)) &&
      <p>Excerpts mention tool permissions. Check the SKILL.md header to confirm any change.</p>}
    {commands.length > 0 && <>
      <b>Commands to explore</b>
      <ul>{commands.map(([command, purpose]) => <li key={command}>
        <code>{reveal(command)}</code>{purpose && " — " + reveal(purpose)}
      </li>)}</ul>
      <p>From the updated instructions. Check the context before running commands.</p>
    </>}
    {commands.length === 0 && added.some(line => /^description:\s+["']?\p{L}/iu.test(line)) &&
      <p>Try asking “Use {reveal(name)} to walk me through this task. Show an example before making changes.”</p>}
    {skill.move ? <p><code>{reveal(skill.move)}</code> · {files} changed {files === 1 ? "file" : "files"}</p> : <details>
      <summary>{files} changed {files === 1 ? "file" : "files"}{evidence && " · Instruction excerpts"}</summary>
      {paths.map(path => <code key={path}>{reveal(path)}</code>)}
      {files > paths.length && <p>Plus {files - paths.length} more files</p>}
      {evidence && <pre>{evidence}</pre>}
    </details>}
    {evidence && evidence.length <= 6000 && <Explanation evidence={evidence} session={session} />}
  </article>;
}

function commitLabel(line: string) {
  const subject = line.replace(/^[a-f0-9]{7,40}\s+/i, "");
  if (/breaking change|^\w+(?:\(.*?\))?!:/i.test(subject)) return "Breaking change";
  if (/^security\b/i.test(subject)) return "Security";
  if (/^fix\b/i.test(subject)) return "Fix";
  if (/^feat\b/i.test(subject)) return "Feature";
  if (/^(perf|improve|enhance)\b/i.test(subject)) return "Improvement";
  return "";
}

export function UpdateNotes({ notes, session }: { notes: PatchNotes; session: string }) {
  return <div className="patchNotes">
    <h3>Patch notes</h3>
    {notes.partial && <p>Some changes could not be attributed. This summary may be incomplete.</p>}
    {notes.flags > 0 && <p className="warning">Review flags in this update · {notes.flags}</p>}
    {notes.outsideReferences > 0 && <p>Check dependencies outside the skill folder · {notes.outsideReferences} possible references</p>}
    {notes.commits.length > 0 && <>
      <ul>{notes.commits.map((line, index) => {
        const label = commitLabel(line);
        const subject = line.replace(/^[a-f0-9]{7,40}\s+/i, "");
        return <li key={index}>{label && <b>{label} · </b>}
          {reveal(label ? subject.replace(/^\w+(?:\(.*?\))?!?:\s*/, "") : subject)}</li>;
      })}</ul>
      <Explanation evidence={notes.commits.map(line => "Commit: " + reveal(line)).join("\n")} session={session} />
    </>}
    {notes.skills.map((skill, index) => <SkillChanges key={index} skill={skill} session={session} />)}
  </div>;
}
