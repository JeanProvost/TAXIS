export const labels = {
  Ready: "Ready",
  Flagged: "Flagged",
  Failed: "Failed",
  Missing: "Missing root",
  IncompleteHistory: "Shallow history",
  Detached: "Detached",
  Truncated: "Partial diff",
  Modified: "Modified",
  Diverged: "Diverged",
  Incoming: "Update available",
  Ahead: "Ahead",
  Current: "Up to date",
  Unmanaged: "Unmanaged",
};

export type EvidenceGroup = {
  context: "Automatic" | "Scripts" | "Settings" | "Instructions" | "Other" | "Examples" | "Documentation" | "Substring";
  area: "Automatic" | "Installed" | "New" | "Other" | "Reference";
  category: "Hooks" | "Permissions" | "Credentials" | "Downloads" | "Execution" | "Environment" | "Addresses" | "Other";
  files: { path: string; file: number | null; lines: number[]; whole: boolean; count: number; batch: number | null; patterns: string[] }[];
};

export type SkillImpact = {
  folder: string;
  name: string;
  change: "Changed" | "Unchanged" | "Added" | "Removed" | "Moved" | "ProbableMove";
  tracked: boolean;
  files: number;
  scripts: number;
  flagged: number;
  instructions: boolean;
  fields: { name: string; before: string | null; after: string | null }[];
  matches: string[];
  references: number[];
};

export type Review = {
  approval: string | null;
  name: string;
  path: string;
  agents: string[];
  state: keyof typeof labels;
  detail: string;
  repository: {
    completeEvidence: boolean | null;
    artifact: string | null;
    base: string | null;
    digest: string | null;
    impact: { skills: SkillImpact[]; shared: number; untraced: number[]; partial: boolean } | null;
    groups: EvidenceGroup[] | null;
    files: { path: string; status: string; kind: "Text" | "Binary" | "Encoding" | "Submodule";
      oldMode: string; newMode: string; pages: number }[] | null;
    blocked: string | null;
    skills: { name: string; path: string; agents: string[] }[];
    remote: string | null;
    branch: string | null;
    upstream: string | null;
    currentSha: string | null;
    upstreamSha: string | null;
    behind: number | null;
    ahead: number | null;
    dirty: boolean | null;
    stat: string | null;
    log: string[] | null;
    warning: string | null;
    flags: { file: string; line: number | null; pattern: string }[];
    diffs: Record<string, string[]>;
  } | null;
};

export type Source = {
  path: string;
  agent: string;
  kind: "Skills" | "Global" | "Core" | "Instruction" | "Project";
};

export type Origin = {
  state: "Unknown" | "Candidate" | "Verified" | "Failed";
  method: string;
  evidence: string;
  repository: string | null;
  relativePath: string | null;
  revision: string | null;
  fingerprint: string | null;
  comparable: boolean;
};

export type Tracked = {
  classified: boolean;
  localOnly?: boolean;
  linkedCheck?: { attempt: string; success: string | null; issue: string | null; commit: string | null;
    status: string | null; blocked: string | null; changed: number; localChanges: string[] | null } | null;
  mapping?: Origin | null;
  origin?: Origin | null;
  link?: { repository: string; relativePath: string } | null;
  compared?: { attempt: string; issue: string | null; success: string | null; commit: string | null;
    outcome: string | null; hash: string | null; changed: number; files: string[] | null } | null;
  installation?: { kind: string; repository: string | null; plugin: string | null;
    version: string | null; evidence: string | null } | null;
  seen: { path: string; hash: string | null; blockHash: string | null; personalHash: string | null;
    invalidMarkers: boolean; overridePresent: boolean };
  matchedCore: string | null;
  reviewedPersonal: string | null;
  revision: string;
  reviewed: string | null;
  reviewedBlock: string | null;
  pending: boolean;
  savedForReview: boolean;
};

export type Coverage = {
  source: Source;
  attempt: string;
  success: string | null;
  issue: string | null;
  skippedLinks: number;
  links?: { path: string; target: string | null }[] | null;
  optionalMissing?: boolean;
  files: Tracked[];
};

export type ScanResult = {
  id: string;
  kind: "Inventory" | "Registration" | "Comparison" | "Upstream";
  status: "Complete" | "Partial" | "Failed" | "Skipped";
  skills: number;
  flags: number;
  completeEvidence: boolean | null;
  inventory: { files: number; baseline: boolean; added: number; modified: number; removed: number;
    classified: number; verified: number; candidate: number; unknown: number; unresolved: number } | null;
};

export type Workspace = {
  sources: Coverage[];
  history: { scan: ScanResult | null; time: string; path: string; action: string; hash: string | null;
    linkedBackup?: { id: string } | null; notes?: PatchNotes | null }[];
  saveSnapshots: boolean;
};

export type PatchNotes = {
  skills: { name: string; change: string; files: number; paths: string[]; added: string[]; removed: string[];
    permissionsChanged?: boolean | null; move?: string | null }[];
  commits: string[]; flags: number; outsideReferences: number; partial: boolean;
};

export const explainNotes = (token: string, evidence: string) =>
  request<{ summary: string; source: string }>("notes/explain", token, "POST", { evidence, confirmed: true });

async function request<T>(path: string, token: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/" + path, {
    method, headers: { "X-Taxis": token, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal,
  });
  if (response.status === 403) throw new Error("Session expired. Reload this page.");
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new Error(problem?.error ?? "Request failed. Check the local server and reload.");
  }
  return response.json();
}

export const openSession = () => request<{session: string; suggestions: Source[]}>("session", "start");
export const loadPreview = (token: string) => request<{ reviews: Review[]; errors: string[] }>("preview", token);
export const loadWorkspace = (token: string) => request<Workspace>("workspace", token);
export type RulePreview = {
  approval: string;
  sourcePath: string;
  sourceHash: string;
  targets: { agent: string; path: string; before: string; after: string; from: string; to: string; overridePresent: boolean }[];
};
export type Approval = {
  action: "rules/install" | "update" | "linked/apply";
  approval: string;
  flagsAcknowledged: boolean;
};
export const previewRules = (token: string) => request<RulePreview>("rules/preview", token, "POST");
export const applyChange = (token: string, { action, ...approval }: Approval) =>
  request<{ workspace: Workspace; outcomes: Workspace["history"] }>(action, token, "POST", { ...approval, confirmed: true });
export type LinkedTarget = { path: string } | { backup: string };
export type LinkedPreview = {
  approval: string | null; path: string; link: { repository: string; relativePath: string };
  commit: string; tree: string; restore: boolean; replacement: boolean; blocked: string | null;
  outsideReferences: string[];
  files: { path: string; patch: string | null; before: string | null; after: string | null;
    beforeSize: number | null; afterSize: number | null }[];
};
export const previewLinked = (token: string, target: LinkedTarget) =>
  request<LinkedPreview>("linked/preview", token, "POST", target);
export type ProjectScope = { project: string; directory: string };
export type Inspection = {
  layers: { directory: string; agents: boolean; override: boolean; claude: boolean; importLine: number | null;
    commands: boolean; duplicatedRules: boolean }[];
  lessons: { path: string; line: number; text: string; hash: string }[];
};
export const inspectProject = (token: string, scope: ProjectScope, signal: AbortSignal) =>
  request<Inspection>("project", token, "POST", scope, signal);
export type UpstreamReport = { time: string; reviews: Review[]; errors: string[]; history: Workspace["history"] };
export const checkUpstream = (token: string, selected: Review[], signal: AbortSignal) =>
  request<UpstreamReport>("upstream", token, "POST",
    selected.map(item => ({ path: item.path, remote: item.repository?.remote })), signal);
export type ReviewPage = {
  base: string;
  target: string;
  digest: string;
  page: number;
  pages: number;
  rows: { text: string; line: number | null; change: "Added" | "Removed" | ""; continued: boolean }[];
};
export const loadPage = (token: string, position: { artifact: string; file: number; page?: number; line?: number }, signal: AbortSignal) =>
  request<ReviewPage>("artifact", token, "POST", position, signal);
export type LocalComparison = {
  previousPresent: boolean; currentPresent: boolean; previous: string | null; current: string | null;
  previousSource: string | null; editRestriction: string | null;
};
export type MarkdownPreview = { approval: string; before: string; after: string };
export const loadComparison = (token: string, revision: string, signal: AbortSignal) =>
  request<LocalComparison>("local/" + revision, token, "GET", undefined, signal);
export const previewMarkdown = (token: string, revision: string, text: string) =>
  request<MarkdownPreview>("edit/preview", token, "POST", { revision, text });
export type Action = { path: "sources"; sources: Pick<Source, "path" | "kind">[] }
  | { path: "lesson"; scope: ProjectScope; hash: string }
  | { path: "link"; link: { path: string; repository?: string; relativePath?: string; localOnly?: boolean } }
  | { path: "linked/check"; paths: string[] }
  | { path: "compare"; selected: { path: string; remote: string }[] }
  | { path: "snapshots"; enabled: boolean }
  | { path: "edit/save"; approval: string }
  | { path: "scan" | `review/${string}` } | { path: "forget"; sourcePath: string };
export const update = (token: string, action: Action, signal?: AbortSignal) =>
  request<Workspace>(action.path, token, "POST", action.path === "lesson" ? { scope: action.scope, hash: action.hash } :
    "sources" in action ? action.sources :
    "link" in action ? action.link :
    "selected" in action ? action.selected :
    "paths" in action ? action.paths :
    "enabled" in action ? { enabled: action.enabled } :
    "approval" in action ? { approval: action.approval, confirmed: true } :
    "sourcePath" in action ? { path: action.sourcePath } : undefined, signal);
