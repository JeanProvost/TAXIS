import { useState, type ReactNode } from "react";
import type { EvidenceGroup, Review, SkillImpact } from "./api";
import { reveal, type Position } from "./ReviewFiles";
import "./evidence.css";

type Repository = NonNullable<Review["repository"]>;

const contexts = {
  Automatic: "Hooks and agent configuration",
  Scripts: "Scripts",
  Settings: "Configuration files",
  Instructions: "Skill instructions",
  Other: "Other files",
  Examples: "Tests, examples and reference folders",
  Documentation: "Documentation and text",
  Substring: "Possible false positives · eval in retrieval",
} satisfies Record<EvidenceGroup["context"], string>;

const areas = {
  Automatic: "Automatic", Installed: "Existing skill folder", New: "New skill folder",
  Other: "Shared file", Reference: "Reference file",
};

const categories = {
  Hooks: ["Hooks", "A hook file changed, or a line defines hooks. Hooks run commands automatically."],
  Permissions: ["Permissions and tool access", "Mentions permissions, allow lists or allowed tools."],
  Credentials: ["Credential terms", "Mentions tokens, secrets, API keys or SSH keys. “Token” also matches ordinary text about language models."],
  Downloads: ["Download commands", "Mentions a command that can fetch content from the internet."],
  Execution: ["Running or encoding code", "Mentions eval, exec or base64. “Eval” also matches words such as retrieval."],
  Environment: ["Environment variables", "Reads environment variables, which can hold credentials."],
  Addresses: ["Web addresses", "Adds a link or an address the code may contact."],
  Other: ["Other patterns", "The scanner matched a pattern TAXIS doesn’t describe yet."],
} satisfies Record<EvidenceGroup["category"], [string, string]>;

// Readable names for the installed scanner's patterns. Anything else is shown as written.
const patternNames: Record<string, string> = {
  "hook changed": "hook file changed",
  [String.raw`[\"']?hooks?[\"']?\s*:`]: "hook setting",
  [String.raw`permissions?|allow[-_ ]?list|allowed[-_ ]?tools|[\"']allow[\"']`]: "permission, allow list or allowed tools",
  "api[_-]?key": "API key",
  "https?://": "web address",
  "exec\\(": "exec(",
  "env\\[": "env[",
  "os\\.environ": "os.environ",
  "\\$env:": "$env:",
  "\\.ssh": ".ssh",
};

const fields: Record<string, string> = {
  description: "Changes when an agent chooses this skill.",
  when_to_use: "Changes when an agent chooses this skill.",
  "allowed-tools": "Changes which tools the skill can use.",
  "disallowed-tools": "Changes which tools the skill can use.",
  hooks: "Can run commands automatically.",
  "disable-model-invocation": "Changes how the skill can be started.",
  "user-invocable": "Changes how the skill can be started.",
  name: "Changes the skill’s name.",
};

const count = (value: number, noun: string, plural = noun + "s") => `${value.toLocaleString()} ${value === 1 ? noun : plural}`;
const marks = (group: EvidenceGroup) => group.files.reduce((sum, file) => sum + file.lines.length + (file.whole ? 1 : 0), 0);

function Batches<T>({ items, render }: { items: T[]; render: (item: T) => ReactNode }) {
  const [shown, setShown] = useState(50);
  return <>
    {items.slice(0, shown).map(render)}
    {shown < items.length && <button className="link" onClick={() => setShown(shown + 200)}>
      Showing {shown} of {items.length}. Show more　›
    </button>}
  </>;
}

type EvidenceFile = EvidenceGroup["files"][number];

function repeated(files: EvidenceFile[]) {
  const batches = new Map<number | string, EvidenceFile[]>();
  for (const file of files) {
    const key = file.batch ?? file.path;
    const batch = batches.get(key) ?? [];
    batch.push(file);
    batches.set(key, batch);
  }
  return [...batches.values()];
}

export function EvidenceGroups({ repo, show }: { repo: Repository; show: (position: Position) => void }) {
  const groups = (repo.groups ?? []).map(group => ({ ...group, batches: repeated(group.files) }));
  function entry({ path, file, lines, whole, patterns, count: total }: EvidenceFile) {
    return <button className="flag" key={path} disabled={file === null}
      onClick={() => file !== null && show(lines[0] === undefined ? { file } : { file, line: lines[0], lines })}>
      {reveal(path)}
      <small>{count(total, "flag")} · {lines.length > 0 && `${count(lines.length, "line")} · `}{whole && "Whole file · "}{patterns.map(pattern => patternNames[pattern] ?? pattern).join(", ")}</small>
    </button>;
  }
  return <div className="evidence">
    <h3>Security evidence</h3>
    <p>{repo.flags.length === 0 ? "The scanner matched no patterns in the added lines. This doesn’t establish that the update is safe."
      : "Pattern matches need human review. A match alone doesn’t establish a vulnerability. One line can appear under several types."}</p>
    {groups.length > 0 && <p>{count(repo.flags.length, "original flag")} · {count(groups.reduce((sum, group) => sum + group.batches.length, 0), "review group")} by context and pattern type.
      {" "}Location and wording guide review order. Even examples can run commands.</p>}
    {(Object.keys(contexts) as EvidenceGroup["context"][]).map(context => {
      const members = groups.filter(group => group.context === context);
      if (!members.length) return null;
      const flags = members.reduce((sum, group) => sum + group.files.reduce((total, file) => total + file.count, 0), 0);
      return <details key={context} open={context === "Automatic" || context === "Scripts"}>
        <summary><b>{contexts[context]}</b> · {count(flags, "flag")}</summary>
        {members.map(group => <details key={group.area + group.category}>
          <summary>{categories[group.category][0]} · {areas[group.area]} · {count(marks(group), "location")} in {count(group.files.length, "file")}</summary>
          <p>{categories[group.category][1]}</p>
          <Batches items={group.batches} render={batch => {
            const first = batch[0];
            if (!first) return null;
            return batch.length === 1 ? entry(first) : <details key={first.path}>
              <summary>Identical matches in {count(batch.length, "file")} · {reveal(first.path)} and {batch.length - 1} more</summary>
              <Batches items={batch} render={entry} />
            </details>;
          }} />
        </details>)}
      </details>;
    })}
  </div>;
}

function summary(skill: SkillImpact) {
  const [match] = skill.matches;
  if (skill.change === "Moved") return `Moved without changes to ${skill.matches.join(", ")}.`;
  if (skill.change === "ProbableMove") return `Likely moved to ${match} with edits. Comparing matching folders, ${count(skill.files, "file")} changed, including ${count(skill.scripts, "script")}. ${skill.instructions ? "Instructions changed." : ""}`;
  if (skill.change === "Unchanged") return "The folder is unchanged. A referenced file changed.";
  if (skill.change === "Added") return `New skill with ${count(skill.files, "file")}.`;
  if (skill.change === "Removed") return "The update removes this folder." + (!match ? " No replacement identified."
    : skill.matches.length > 1 ? ` Possible replacements appear at ${skill.matches.join(", ")}. TAXIS can’t tell which one replaces it.`
    : ` An unconfirmed candidate appears at ${match}. The details compare the two.`);
  return [skill.instructions && "Instructions changed.", !skill.instructions && !skill.fields.length && "Only supporting files changed.",
    `${count(skill.files, "changed file")}${skill.scripts ? `, including ${count(skill.scripts, "script")}` : ""}.`].filter(Boolean).join(" ");
}

type Links = { repo: Repository; show: (position: Position) => void };

function FileLinks({ indices, repo, show }: Links & { indices: number[] }) {
  return <Batches items={indices} render={file =>
    <button className="flag" key={file} onClick={() => show({ file })}>{reveal(repo.files?.[file]?.path ?? "Unknown path")}</button>} />;
}

function Skill({ skill, ...links }: Links & { skill: SkillImpact }) {
  const known = skill.fields.filter(field => fields[field.name]).map(field => field.name);
  return <details className="skillImpact">
    <summary><b>{reveal(skill.name)}</b> · <span className={skill.change === "Removed" ? "warning" : ""}>{skill.change === "ProbableMove" ? "Probable move with edits" :
        skill.change === "Unchanged" ? "Shared file changed" : skill.change}</span>
      {(skill.change === "Changed" || skill.change === "ProbableMove") && known.length > 0 && <span className="warning"> · {known.join(", ")}</span>}
      {skill.flagged > 0 && ` · ${count(skill.flagged, "flagged line")}`}</summary>
    <code>{reveal(skill.folder)}</code>
    <p>{reveal(summary(skill))}</p>
    {skill.change === "Removed" && skill.matches.length === 1 && skill.instructions && <p>Instructions differ between the two.</p>}
    {skill.references.length > 0 && <>
      <small>Changed files referenced in either revision</small>
      <FileLinks {...links} indices={skill.references} />
    </>}
    {skill.fields.map(field => <div key={field.name}>
      <small>{reveal(field.name)}</small>
      {fields[field.name] && <p>{fields[field.name]}</p>}
      {skill.change !== "Added" && <p className="fieldValue deletion">Before: {field.before === null ? "Not set" : reveal(field.before)}</p>}
      <p className="fieldValue addition">{skill.change !== "Added" && "After: "}{field.after === null ? "Not set" : reveal(field.after)}</p>
    </div>)}
  </details>;
}

const order = ["Removed", "ProbableMove", "Changed", "Moved", "Unchanged", "Added"];

export function Impact({ repo, agents, show }: Links & { agents: string[] }) {
  if (!repo.impact) return <><h3>Skill impact</h3><p className="warning">Skill impact could not be worked out. Use the complete diff.</p></>;
  const { skills, shared, untraced, partial } = repo.impact;
  const renderSkill = (skill: SkillImpact) => <Skill key={skill.folder} skill={skill} repo={repo} show={show} />;
  const affected = skills.filter(skill => (skill.change !== "Unchanged" || skill.references.length > 0) && skill.change !== "Added")
    .sort((a, b) => order.indexOf(a.change) - order.indexOf(b.change) || b.fields.length - a.fields.length);
  const added = skills.filter(skill => skill.change === "Added");
  const unchanged = skills.filter(skill => skill.change === "Unchanged" && !skill.references.length);
  return <div className="evidence">
    <h3>Skill impact</h3>
    {agents.includes("Claude marketplace") && <p>This is a marketplace copy. Claude Code keeps installed plugins in a separate cache, which this update doesn’t change.</p>}
    <p>{count(affected.length, "existing skill")} affected · {added.length} added · {unchanged.length} unchanged</p>
    {shared > 0 && <p>{shared - untraced.length} of {shared} shared files have literal references in skill text, scripts or settings.
      {" "}References suggest possible use. Dynamic paths and indirect dependencies may be missed.</p>}
    {partial && <p className="warning">Reference search incomplete. Some files could not be checked.</p>}
    {affected.map(renderSkill)}
    {added.length > 0 && <details><summary>Added skills ({added.length})</summary>
      {added.map(renderSkill)}</details>}
    {unchanged.length > 0 && <details><summary>Unchanged skill folders ({unchanged.length})</summary>
      {unchanged.map(skill => <code key={skill.folder}>{reveal(skill.folder)}</code>)}</details>}
    {untraced.length > 0 && <details><summary>Shared files with unknown impact ({untraced.length})</summary>
      <FileLinks repo={repo} show={show} indices={untraced} /></details>}
  </div>;
}
