# TAXIS | Product and implementation plan

**Recommendation** — Build a local Windows application for reviewing changes to AI skills and instructions. Start with a read-only release that answers three questions in one screen. What changed since I last reviewed it? Which agents and projects does it affect? What evidence supports the next action?

TAXIS is a working name from the folder. The design assumes one user, multiple local repositories and occasional offline use. The mockup uses illustrative data and shows the eventual review flow.

![Review queue with a selected hook change](TAXIS-review.png)

## Phase 6 Windows release · December 15, 2026

Extract the entire `bin/TAXIS-Windows-x64.zip` archive. Run `Taxis.exe` from the extracted folder, keep its console open and visit [TAXIS](http://127.0.0.1:5186). Press Ctrl+C in the console to stop. Windows x64 and the ASP.NET Core 10 runtime are required. Upstream checks also need Python, Git and the installed skill-updates script described below. The published UI runs locally without Node or a frontend development server.

The first scan creates a baseline for the sources you choose. Local and upstream scans have a Cancel action. After confirming a write, let verification finish and check History. If workspace data is unreadable, preserve `%LOCALAPPDATA%\TAXIS\workspace.json`, restore a known-good copy and reload. TAXIS does not automatically make backups.

**Build and verify** from the project root using a clean output directory.

```powershell
npm.cmd ci
npm.cmd run build
dotnet build -warnaserror
npm.cmd run typecheck
dotnet format --verify-no-changes --no-restore
dotnet publish --no-restore -c Release -o bin/TAXIS-Windows-x64 --nologo -warnaserror -p:DebugType=none -p:DebugSymbols=false -p:IntermediateOutputPath=obj/phase6/pack/ -p:IsTransformWebConfigDisabled=true
python -B scripts/verify.py --build bin/TAXIS-Windows-x64
```

**Release evidence** — The published build passed 12 automated tests on Windows x64 with ASP.NET Core 10.0.13. Checks included foreign working-directory startup, invalid workspace handling, cross-origin rejection and disposable write tests that compared files outside selected targets and app storage. Real read-only inventory matched 259 SKILL.md files and their independent SHA-256 hashes across five roots. Two linked paths were excluded. Timestamps and file contents remained unchanged. One local run measured 633 ms to session availability, 116 ms for initial inventory and 114 ms for rescan. These timings are machine-specific.

Separate Chrome checks covered keyboard focus and return, Ctrl+K, arrows, Enter, Escape, long paths, 320–1440 CSS pixel widths, simulated 150% scaling, reduced motion, external requests blocked, interrupted scanner processes, local cancellation and recovery after restoring valid data. The Skills screen's sampled active text contrast was at least 5.67 to 1. These checks do not establish full accessibility conformance. Physical display scaling, assistive technology, other machines, live HTTPS updates and real agent-file writes were not tested.

## Phase 5 controlled updates · December 15, 2026

**Upstream → Review update** opens the exact checkout, destination, affected skills, full commit IDs and text patch. Check any flagged lines separately, approve the displayed changes and choose **Apply update**. The server consumes the approval once, fetches again in isolation and compares the evidence. It checks branch tracking, clean status and ancestry before a fast-forward to the reviewed commit and verifies HEAD afterward. A new scan or changed evidence requires fresh review. Updating a marketplace checkout does not establish which cached plugin version an agent uses.

TAXIS refuses automatic application for registered project checkouts, unsupported Git configuration, missing tracking, detached or dirty checkouts, uncertain ancestry, flagged lines that cannot be located, diffs that cannot be fully accounted for, binary, submodule or non-UTF-8 changes and diffs over 64 MB. Use manual review in these cases. Rollback is manual. Never reset a checkout automatically.

**Instructions → Preview installation** shows separate managed-block changes and before/after file hashes. The source and both existing targets must be tracked and readable as UTF-8, with a single ordered marker pair in each destination. A different CODEX_HOME blocks installation. TAXIS uses the installer’s markers and stages replacements itself to preserve personal bytes and BOMs. It rechecks all three files before writing and verifies each replacement. Each file is replaced atomically. The pair can finish partially. If that happens, inspect History, resolve the failure and preview again. Start fresh agent sessions after installation.

The tests use disposable files and local Git remotes only. They exercise stale and reused approvals, flagged changes, missing evidence, working tree changes, detached HEAD, missing tracking, unrelated history, an upstream move, changed source and target files, malformed markers, UTF-8 preservation, a locked second target and partial recovery. Live HTTPS updates and writes to installed instructions remain untested.

## Phase 4 instruction review · December 15, 2026

In **Settings**, select the shared source and both global files, then scan. **Instructions** compares each managed block with core.md independently of personal text. Each target remembers the most recent matching hash even after a file is acknowledged. When a first scan finds different versions, TAXIS reports that the origin is unknown. Missing, duplicated, incomplete and reversed markers are surfaced separately from normal drift.

Register a project folder in **Settings**. In **Projects**, select the project and agent. Leave the working directory empty for the root or enter a relative path such as `src/client` and press **Inspect**. The project view reads files only along that path and excludes links. Routine local scans still track top-level project files. The global layer reflects the last local scan. The project layers show detected files and likely precedence, including nonempty Codex overrides and standalone Claude imports written as `@AGENTS.md` or `@./AGENTS.md`. The checklist detects a root Commands heading and possible verbatim copies of shared rules. Verify actual loading in fresh sessions before relying on these hints.

**Global lessons** shows level-two Markdown entries tagged `Applies to: global` in project LESSONS.md files on that path. **Mark lesson reviewed** rechecks the selected entry and records a path and content hash in History. An edited version needs review again. No lesson text is saved to workspace storage. File review and lesson review are independent. Promotion to core.md remains manual.

## Phase 3 upstream review · December 15, 2026

Register skill folders in Settings, then use **Scan locally** to refresh the inventory. Open **Upstream → Find repositories** to inspect checkout paths and destinations offline. Select checkouts and click **Fetch selected** to contact only those remotes. Refresh scope if a destination changes. Cancel stops the running scanner. Each fetch has a 20-second limit and the whole operation has a three-minute limit.

TAXIS runs `upstream.py` with the installed checker at `~/.codex/skills/skill-updates/scripts/check_updates.py`. Both the dashboard and upstream integration tests require that checker, Python and Git for upstream operations. The adapter groups tracked SKILL.md files by the closest Git checkout within each registered skill root. It excludes linked Git directories and repositories above the root. For the suggested Claude plugins source, only marketplace checkouts are eligible. The suggested Codex cache stays inventory-only. A marketplace checkout does not establish which version is active.

The adapter supports credential-free HTTPS URLs and converts standard `git@github.com:owner/repo.git` addresses to HTTPS before selection. It uses temporary Git metadata, suppresses interactive credentials, skips redirects and leaves installed refs untouched. Private remotes requiring credentials, other SSH hosts, linked worktrees and custom Git configuration may be unavailable. Detached checkouts and branches without a tracked remote compare against the origin default branch.

The latest selection's report stays in the open dashboard until reload or local inventory changes. History retains the checkout path, time, revision pair and result counts for completed checks. Diffs, commit messages and raw flags are kept out of the workspace file. **Open complete diff** pages through every changed file between the two exact commits shown. The pages stay in memory and expire with the approval, so a new fetch or local scan requires a fresh review. **Skill impact** compares each skill at both commits and shows changed trigger descriptions, tool access and instructions, plus moved, removed and added skills. **Security evidence** sorts every flag by location and type, with hooks and agent configuration first. Sorting never clears a flag. Click a file to step through its flagged lines. Control characters are spelled out. Partial history and non-text changes limit review completeness.

Verification used disposable local Git history under an isolated fixture home, including a four-skill checkout, a changed hook, a missing excerpt, a changed remote, dirty and detached states, and cache exclusions. Real marketplace discovery was checked offline. Phase 7E subsequently verified HTTPS checkout fetching for four selected GitHub repositories.

## Phase 8A · Evidence quality · 16 December 2026

In **Security evidence**, open a context and pattern category. Expand identical matches to see each file and step through its lines. Grouping compares matched text and patterns, so surrounding code can differ. TAXIS separates likely substring matches such as eval inside retrieval unless another eval occurs on the same line. Hooks and agent configuration stay first. All flags and approval requirements remain in force.

**Skill impact** distinguishes unchanged folder moves from probable edits. A probable move requires a unique same-name pair and either matching declared names equal to the folder name or an unchanged SKILL.md. Ambiguous arrivals remain separate. Script counts compare relative file paths and Git objects across a move.

Open shared-file links to inspect changes referenced by a skill in either revision. The search checks literal paths in Markdown, recognized scripts and settings, up to 64 MB per revision. Quoted paths with spaces, generated paths, indirect imports and unsupported formats may be missed. A textual mention alone cannot establish runtime use.

Offline measurement on disposable Git fixtures used the locally available upstream commits for caveman, AgriciDaniel-claude-obsidian, ponytail and obsidian-skills (2,064, 151, 390 and 119 commits behind respectively). All 24,115 flags retained their location and pattern. Before expanding identical matches, 8A showed 2,774 review groups compared with 2,959 file entries in 7E. This measures presentation, not time saved. The fixtures included 187 retrieval matches, 59 shared files with literal references and five probable moves with edits.

## Phase 7E · Coverage and scan history · 16 December 2026

Open **Skill coverage** on Review or Skills. Each present SKILL.md counts once per registered source, including separate profiles and cached versions. The denominator includes last-known files from inaccessible sources, with incomplete coverage marked. Removed files remain reviewable outside these metrics. Classification means an installation type was identified. An unknown origin with no installation type is unclassified. Origin evidence is independent. Select a count to filter Skills.

A successful skill comparison refers to the last scanned SKILL.md hash. It can age as upstream or sibling files change. An outdated hash or incomplete source makes a retained success stale. A failed retry on the same hash counts as failed. Unattempted includes skills without a comparable source. Upstream separately reports evidence completeness for checkouts with incoming changes. It does not measure human review or approval.

**History → Scans** groups registration, local inventory, comparison and upstream checks by run. File changes compare each source with its previous successful snapshot. Baselines start at zero. Failed sources contribute no file changes. Parenthesized totals compare complete runs of the same type and target paths. **Activity** keeps older records and individual actions. Scan summaries share the existing workspace save and never grant approval.

On 16 December 2026 the staged scanner fetched four approved GitHub checkouts covering 41 tracked skills. All four required manual review because of binary changes. A disposable host replayed the results and retained the partial scan across restart. No installed files changed. See [the handoff](handoffs/TAXIS-HANDOFF.md) for revisions and counts.

## Phase 2 local dashboard · December 15, 2026

After the build steps below, run `dotnet run --no-build` and open [TAXIS](http://127.0.0.1:5186). Select suggested roots or enter an absolute path under your Windows user folder. Settings lets you add or stop tracking sources. Stopping tracking clears the baseline and retains history. Use [the separate preview](http://127.0.0.1:5186/?preview) for the synthetic Phase 1 results.

The first successful scan of a source establishes its baseline. **Scan locally** checks local files only. Skills folders include SKILL.md recursively, excluding Git metadata and links. A project folder checks top-level AGENT.md, AGENTS.md, AGENTS.override.md, CLAUDE.md, SOUL.md and LESSONS.md. Custom Markdown files are tracked individually. Shared rules comparison uses the default Codex and Claude locations. Register core.md as well to check the installed blocks. No fetched changes, automatic updates or file contents are stored.

Use **Ctrl+K** to search across sources. Review a change in the inspector and use **Mark as reviewed** to acknowledge that scanned version. Later changes reappear after scanning. A failed source keeps its previous results. Coverage and Settings show missing sources and skipped links.

Pending separate package approval, this build uses React state and atomically replaces `%LOCALAPPDATA%\TAXIS\workspace.json` with paths, hashes, review metadata and activity. SQLite and TanStack Query remain planned.

## Phase 1 preview · December 15, 2026

From the project root, run `npm ci` on a fresh checkout, then `npm run build`, `dotnet build -warnaserror`, `npm run typecheck`, `dotnet format --verify-no-changes --no-restore` and `python -B scripts/verify.py`. The browser tests launch the Debug host on a fixture port and Chrome on Windows. Rebuild the frontend after source edits.

The preview uses only synthetic inputs. The installed scanner's check and review functions processed simulated Git responses. TAXIS supplies root availability separately. No live scanning, storage or writes are enabled. React, React DOM, TypeScript, Vite and React types are locked in package-lock.json. Defer SQLite and TanStack Query until the persistent inventory arrives.

Confirmed Git roots relative to the user home were `Repositories/Heureka`, `Repositories/VitalStackBackend`, `Repositories/VitalStackFrontend` and `Mnemion/claude-obsidian`. The trading bot path remains unknown. These are discovery candidates only. No project has been enrolled.

## How the two handoffs fit together

The skill workflow brings changes **in** from upstream. The rules workflow sends approved changes **out** from one local source to several destinations. Both belong in one review queue. Each needs its own comparison and approval rules.

| Item | Compare | Review unit and next step |
| --- | --- | --- |
| Git-managed skills | Installed commit against tracked upstream | One checkout, with every affected skill and agent listed. Review flags and diff together. |
| Plugin caches and copied skills | Local fingerprint against last review | Inspect changes and identify the owner. Route managed updates to the plugin manager. |
| Shared rules | Trimmed core.md against each installed marker block | One source change with separate Codex and Claude Code results. Preview both before installation. |
| Project instructions | Current file against last reviewed version | Show project, scope, imports and potential overrides. Open the original file. |
| SOUL.md, AGENT.md and custom files | Explicitly selected file against its own baseline | Track independently. Never infer which agent uses a file from its name alone. |
| LESSONS.md | New or edited entries marked global | Review a candidate for manual promotion into core.md. Keep the log in its project. |

### Evidence from this machine · December 15, 2026

- The [skill handoff](handoffs/skill-updates%20%E2%80%94%20handoff.md) describes a future contract. The installed `~/.codex/skills/skill-updates/scripts/check_updates.py` accepts `--json-only` and emits `repos`, `unmanaged` and `errors`. Map `current_sha`, `upstream_sha`, `upstream` (a ref), `log`, `stat`, per-path `diffs`, `flags`, `warning` and `error`. Handle partial records and the literal truncation marker. No streaming, single-repo option, schema version or separate applier was present in that installation.
- Raw SKILL.md counts were 9 in ~/.codex/skills, 2 in ~/.agents/skills, 14 in ~/.claude/skills and 120 in ~/.claude/plugins. Another **114** were under ~/.codex/plugins/cache, outside the scanner's default roots. Cached versions and duplicates can inflate these counts. Label cache entries as discovered until active installation is confirmed. Neither ~/.hermes/skills nor ~/.hermes/SOUL.md was present. Offer a path picker.
- The [rules handoff](handoffs/agent-rules-handoff.md) and local ~/agent-rules/install.ps1 agree on two managed blocks, CODEX_HOME support and a Codex override warning. The installer writes targets sequentially. A second-target failure can leave the first updated. Check both before any write and verify each afterward.
- Project migration status remains unknown. Offer VitalStack, Heureka, claude-obsidian and the trading bot as onboarding candidates. Confirm their paths. Never bulk-rewrite nested CLAUDE.md files, especially plugin content. Treat agent loading behavior from the handoff as a diagnostic hypothesis until verified with the installed versions.

## Product design

**Review** opens on changes since the last review. Prioritize flagged changes and failures, then show remaining updates by commits behind. Group related changes under one decision. Keep incomplete coverage visible even when the queue is empty. Acknowledging a revision clears only that revision. A new commit or edit reopens it.

**Skills** searches by skill, agent, source, repository and management method. Expand a skill to see its paths and checkout. Link matching names across agents without merging separate installations. Surface changed trigger descriptions alongside script, hook and permission changes. A pattern match is a review cue, never a vulnerability verdict.

**Instructions** shows core.md above the two destinations. Compare only managed text for synchronization. Show personal edits separately. Distinguish source edited, destination edited and both changed using the last verified matching state. If history is missing, say “Mismatch, origin unknown.” Keep project and custom files outside this install flow.

**Projects** lets you choose a project, agent and working directory. Show the likely instruction order with paths and evidence for each import or override. Distinguish detected files from verified loading. Include a migration checklist for project commands, duplicated global text, Claude imports and a fresh-session check.

**History** groups scan results, acknowledged versions and verified writes by date. Retain the before and after hashes, affected paths, time and outcome. **Settings** owns project roots, exclusions, scanner location, retention and optional schedules. Show the last successful check separately from the latest attempt.

### Visual direction

- Use graphite surfaces, fine dividers, cool white text and a restrained cyan selection accent. Reserve amber for review and red for failures. Pair every color with text or an icon. Avoid decorative charts, glow and ornamental motion.
- Use Segoe UI Variable with Segoe UI fallback and Consolas for hashes, paths and diff lines. Define shared tokens before styling. Start with an 8 px spacing grid, 14–16 px body text, 32 px page headings and 6–8 px corners.
- At 1440 px, use a 216 px navigation rail, a flexible list and a roughly 520 px inspector. Below 1200 px, collapse navigation and open details over the list. Preserve scroll, selection and focus on return. Expand long diffs into a full-width view.
- Ctrl+K searches all sources. Arrow keys move through results, Enter opens details and Escape returns. Never bind a single key to a write. Test visible focus, screen reader labels, contrast, reduced motion, long paths and Windows display scaling.
- Give first use, scanning, offline, partial coverage, stale data, missing tools and genuinely clear queues distinct messages. During a scan keep previous results visible with their age. Show indeterminate progress until the scanner supports real progress events.

## Recommended architecture

Use **React and strict TypeScript** with a **.NET 10 ASP.NET Core** host serving the built UI over loopback. Launch in the default browser. This keeps Python, Git, PowerShell and local paths on the machine and fits the existing stack. Defer desktop packaging until tray or background operation is needed. Confirm new packages before implementation.

- Serve the UI and API from one origin. Restrict the host and origin, require a per-launch session for local data and actions, and reject arbitrary paths and commands. Resolve selected IDs to registered canonical paths on the server. Check links and junctions against allowed roots.
- Keep endpoints thin. Use a shared UI client and TanStack Query for server data. Run the installed Python scanner as a cancellable subprocess with a bounded timeout. Capture JSON separately from diagnostics. Do not run scans concurrently. A fetch updates Git metadata and contacts remotes, so make network checks explicit.
- Offer an offline inventory first. Enumerate selected roots without executing discovered content. For network scans, show configured scope first. The existing scanner discovers and fetches in one pass and follows links. Require an explicit approved-root mode or equivalent isolation before using it on arbitrary projects. Never treat a project repository containing skills as an independently updatable skill checkout.
- Store local state under %LOCALAPPDATA%/TAXIS in SQLite. Track roots, installations, checkouts, files, scans, reviewed revisions and action results. Keep last seen and last reviewed separate. An initial scan establishes a baseline. Missing files count as removed only after a successful scan of their parent.
- Default to hashes and metadata for private files. Use Git history where available and offer opt-in local snapshots for unversioned files with retention and deletion controls. Without a previous snapshot, show “Content changed, previous text unavailable.” Keep raw diffs out of logs. Render untrusted content as inert text.

## Delivery sequence

| Phase | Work | Exit check |
| --- | --- | --- |
| 1 · Groundwork | Confirm roots, project paths and packages. Capture sanitized scanner fixtures. Define the internal data model and design tokens. | Current, flagged, detached, shallow, truncated, unmanaged, missing and failed records render correctly in fixture tests. |
| 2 · First usable release | Build local onboarding, offline inventory, review queue, inspector, search and persistent acknowledgments. Include one real skill, one managed block and one custom file end to end. | Edit a temporary SOUL.md twice. The first change survives restart until reviewed. The second reopens it. A failed scan never clears prior results. |
| 3 · Upstream review | Add scoped Python scans, coverage reporting, repository grouping, exact diff locations and history. Summarize deterministically from available evidence. | A local Git fixture with four skills produces one decision. A hook flag opens the correct line. A missing excerpt is labeled. No working tree changes. |
| 4 · Instruction review | Add both managed targets, project inspection, override/import hints and lesson candidates. | Personal edits cause no false drift. Invalid markers block installation. Custom files and project lessons remain independent. Confirm loading in fresh sessions before claiming it. |
| 5 · Approved writes | Add single-checkout updates and shared-rule installation as separate actions. Record each outcome. | Stale approval, changed target, dirty checkout, detached HEAD, missing tracking, unverified ancestry, malformed markers and partial writes all have tested outcomes. |
| 6 · Release checks | Test on Windows with real read-only roots and disposable write targets. Verify startup, keyboard use, scaling, cancellation, recovery and offline operation. | Build, type check, lint, unit, integration and browser tests pass. Compare inventory to a manual sample and verify no writes outside selected targets and app storage. |

### Approval rules for phase 5

1. Show affected agents, skills, files, exact revisions, flags and review gaps. Require a separate acknowledgment for flagged updates. Block incomplete reviews until the missing evidence is available.
2. Bind approval to one checkout and both reviewed SHAs. Recheck tracking, clean state and fast-forward ancestry immediately before applying. Fast-forward to the reviewed commit only. If upstream moved, require a new review. Verify the resulting HEAD.
3. For shared rules, preview both target diffs, verify unique ordered markers and recheck all three file hashes. Preserve personal content and UTF-8. Use the existing installer only when its output matches the preview. Report partial success per destination and prompt for fresh agent sessions.
4. Keep rollback manual and separately approved. Never automatically reset a working tree. Defer bulk updates, automatic lesson promotion and unattended writes.

### Later additions worth testing

- **Change impact preview** shows every affected project before a global rule edit, with unknown coverage clearly marked.
- **Weekly digest** groups new changes since the last review. Start with manual scans and add scheduling only after scan duration and noise are measured.
- **Optional AI notes** group improvements, fixes, behavior changes and unknowns with file references. Require opt-in before sending content externally. Key results by checkout and both SHAs. Keep review and approval usable without a model.
