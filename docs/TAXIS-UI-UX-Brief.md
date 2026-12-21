# TAXIS / UI & UX design brief

**Design a workspace where someone can tell which instructions their AI tools have, spot a meaningful difference and decide whether to change a file.** The signature moment is seeing the same skill across agents, spotting the copy that differs and opening the evidence in place.

Prepared 2026-12-21 · Windows desktop browser · Current working tree on `patch-notes` · [Local setup](../README.md)

The product map below describes existing behavior, including work in progress where marked. The layouts, wording, visual direction and usability targets are proposals. Navigation and component boundaries are open to redesign. Preserve the meaning of the data and the user's control over writes and network requests.

## 01 / The product in a minute

TAXIS runs on the user's machine. It tracks selected folders and Markdown files for Codex, Claude Code, Hermes and custom projects. A **skill** is a set of instructions an agent can use for a task, usually a folder containing `SKILL.md` and sometimes scripts or other files. **Rules** tell an agent how to work across a machine or inside a project.

Imagine someone who uses two coding agents. Both have a skill called `release-tools`. One copy now asks the agent to publish a build. The other only prepares it. A repository also has a new version available. These are three separate questions.

1. **What do I have?** Find both copies, their locations and who manages each.
2. **What changed here?** Compare the file on disk with the version last reviewed.
3. **What would an update do?** Check the external source, inspect affected files and decide whether to install.

TAXIS can show files and evidence. A cached copy can be inactive. A project reference doesn't prove a skill ran. Different instructions can be intentional. Avoid claims about usage, productivity, safety or which agent actually followed a rule.

### Two readers, one interface

| Design hypothesis | First thing they need | Detail within reach |
| --- | --- | --- |
| A vibe coder knows what they asked the agent to do and may be unfamiliar with Git | “The Claude Code copy changed. Review the new publishing step.” | Plain-language effect, affected folder, what the button changes and recovery options |
| A developer maintaining several checkouts wants to verify the evidence quickly | “Which checkout, branch and files? Why is this blocked?” | Full path, remote, revisions, line numbers, complete diff and check time |

Use a shared reading order of **consequence → scope → evidence → action**. Put familiar words first and exact technical terms beside them. A short explanation should never obscure a file deletion or a failed check.

## 02 / The visual ambition

Aim for the craft of a featured product on [Inspora](https://www.inspora.design/). Judge the design with real paths, mixed statuses and an open diff. The strongest portfolio image should also be a screen someone uses every day.

**Art direction — a precise, dark technical workspace.** Use the alignment of names, agents and file changes as the visual identity. Explore a small TAXIS mark made of aligned parallel strokes with one offset segment. Repeat that geometry in the selected matrix row, diff gutter and focus transitions. Keep the rest quiet.

| Element | Direction to explore |
| --- | --- |
| Composition | A slim labeled navigation rail, broad working surface and contextual inspector. Align page title, key figures and table columns. Separate regions with space and hairlines. Reserve elevation for overlays. |
| Color and light | Start from the existing [tokens](../src/tokens.css) — blue-black canvas, graphite surfaces, cool white type and a luminous cyan selection. Try a restrained wash behind the active comparison. Keep reading surfaces opaque. Use amber for attention, red for failure or deletion and mint for verified outcomes or additions. |
| Typography | A distinctive sans with open counters and clear hierarchy. Tabular numerals for aligned counts. Mono for paths, commands, hashes and code. Test ambiguous characters such as 0/O and 1/l/I. Keep prose easy to read over a long review. |
| Data graphics | Give the comparison matrix the most visual weight. Use directly labeled bars for agent totals and a compact ownership breakdown. Keep categories distinguishable without color. Remove a chart if reading the underlying list answers the question faster. |
| Motion | Follow the selected row into its inspector. Use a short transition for expanding evidence and a stable progress label during checks. Respect reduced motion. Avoid continuous animation, decorative graphs and simulated live feeds. |
| Density | Give the Overview room to breathe. Tighten spacing in lists and diffs while preserving row tracking. Avoid equal-sized tiles for unrelated priorities, glowing borders around every panel and status pills on every noun. |

Design with locally available or bundled assets so the workspace still looks finished offline. The current React app uses CSS variables, an 8px unit, Segoe UI and Consolas. These are a starting point for the design system.

## 03 / Proposed first frame

At desktop width, let the eye move from **what needs me** to **where it differs** to **what I can inspect**. This example uses fictional data. The right-hand panel shows a selected copy, not an automatically inferred cause.

```text
TAXIS          Search skills, files, projects …                         Scan locally
               ─────────────────────────────────────────────────────────────────────
Overview       Overview                                  Last local scan  10:42
Skills         48 copies · 35 names · 3 agents            1 source incomplete  >
Upstream
Instructions   NEEDS ATTENTION                           UPSTREAM
Projects       3 local changes · 4 files   Review >       2 repositories   09:15 >
History  3     1 source couldn't be read   Inspect >      5 linked copies  Unchecked >
Settings
               SKILLS ACROSS AGENTS                       SELECTED COPY
               Shared  /  Different  /  All               release-tools
                                                          Claude Code · Linked
               Skill          Codex   Claude   Hermes     Changed since review
               release-tools    A       B        —        …\release-tools\SKILL.md
               test-runner      A       A        A
               doc-writer       A       ?        —        Review local change >
                                                          View source >
               Skills by agent   ·   Management   ·   Recent activity
```

Here A/B are sketch shorthand for matching or different instruction text **within a row**. In the UI use explicit labels and accessible cell names. A dash means absent from a fully scanned scope. A question mark means insufficient evidence. Multiple copies in a cell open a chooser. Never pick a “correct” version by majority.

**Make the numbers navigable.** Selecting 48 copies should yield 48 copies including caches. Selecting 35 names should yield 35 groups. The three local changes can include a cache replacement involving two files. Five unchecked linked copies are five possible checks, not five updates. Keep the scope visible on arrival and offer a clear way back.

When nothing needs review, let comparison and recent activity move up. If checks are missing, say which ones. On first launch replace the entire composition with a short explanation, suggested sources and **Add sources**. A wall of zeroes teaches the wrong lesson.

## 04 / Product map and design obligations

| Current surface | User goal | Keep visible or easy to reach |
| --- | --- | --- |
| Workspace shell | Find something anywhere or refresh local observations | Global search across skills, files and projects, active context, local scan, busy state, errors and verified outcomes. Clearing search should return to the previous task. |
| Overview | Decide where to start | Attention items, coverage gaps, separate local and remote freshness, copies vs names, agent totals, management, shared skill comparison and recent activity. Opening this page performs no remote check. |
| Skills | Identify the exact installation | Group by name, filter and inspect individual copies. Show agent, path, purpose, command guidance when available, local status, owner, origin evidence and route to the applicable review. Clear stale details immediately when switching copies. |
| Upstream | Find and review external changes | Repositories, Linked and Unlinked. Show selected scope before contacting sources. Separate available, blocked, failed and unchecked results. Keep affected skills, review flags, file excerpts and full evidence connected. |
| Instructions | Check shared and personal rules | Compare shared `core.md` with managed sections of Codex `AGENTS.md` and Claude Code `CLAUDE.md`. Surface missing or invalid markers, personal changes and possible overrides. Preview each destination separately. |
| Projects | Understand which instructions may apply here | Choose project, agent and working directory. Show likely instruction order, overrides, imports, missing files, migration checklist and global lessons to review. Label the order as an estimate. |
| History | Review pending work or reconstruct a past decision | Distinguish actionable **Local changes** from **Scans**, **Activity** and **Patch Notes**. Expose eligible linked backups in Activity. Historical scans cannot authorize a current update. |
| Settings / Sources | Define scope and fix gaps | Suggested sources, custom skills folder, project or Markdown file inside the Windows user directory. Include last success, skipped links, optional absent locations, incomplete-only filter, snapshot preference and stop tracking. |

### Four independent facts about a copy

Avoid compressing these into one green or red badge. A copy can be locally reviewed, linked to a candidate origin, last checked yesterday and blocked from replacement.

| Question | Meaning for the design |
| --- | --- |
| Who manages it? | Git-managed copies update through the checkout. Linked copies have a saved repository and folder. Eligible unlinked copies can be connected. Plugin-managed and bundled copies belong to their manager. Local-only, excluded and unresolved copies need distinct reasons. |
| How certain is the origin? | Show verified, candidate, unknown or failed evidence with its basis. An unknown origin alone doesn't imply danger. A saved link alone doesn't verify the installed baseline. |
| What changed locally? | The first scan establishes a baseline. Subsequent additions, modifications and removals can await review. A scan's changes since the previous scan can differ from the outstanding review queue. |
| How fresh is the comparison? | Local scan, repository check and linked check have independent timestamps and scope. “Same instructions” compares `SKILL.md` content only. Other files may differ. Compare historical totals only across complete scans of the same scope. |

## 05 / Prototype the decisions

### A. First scan and local review

1. Pick suggested locations or add a path. Explain that the scan reads source files and saves a local baseline. Show exactly what is included.
2. Return a useful inventory even when one source fails. Keep its last successful results visibly dated. Route the problem to that source in Settings.
3. From History → Local changes, select a changed file. Show reviewed vs current text, path and agent. If earlier text was never saved, explain why a diff is unavailable. Never represent missing text as a blank file.
4. **Mark as reviewed** updates TAXIS's record only. A paired cache replacement has separate old and new paths to acknowledge. Active use remains unverified.
5. For editable Markdown, separate **Edit Markdown → Preview diff → Save and rescan** from acknowledgment. Allow returning to the draft. A saved edit can still await review.

### B. Review one Git checkout

Select repositories → check for updates → open an incoming change → inspect impact → follow a flag to the exact line → review the full diff → approve or leave.

Keep checkout path, branch, remote, installed and proposed revisions, affected skills and review progress in view. Support file navigation and paginated evidence. Distinguish excerpts from the complete diff. Flags point to material worth reading. Zero flags do not certify safety.

Show any blocker beside the action, with the reason and next step. For eligible updates require acknowledgment of flagged lines when present and explicit approval of the exact changes. **Pull & update** rechecks the remote and fast-forwards one checkout, potentially affecting multiple skills. Rollback is manual. If the target changes during review, require fresh evidence.

### C. Connect, replace and restore a copied skill

Start with an eligible unlinked copy. Enter a public GitHub repository and skill subfolder. **Save link** records a mapping. Checking it contacts the source. Updating it replaces one local skill folder.

Show installed vs proposed files, additions, edits, deletions, binary content, references outside the folder and any blocker. Make an unverified baseline prominent. Use **Replace with reviewed version** when appropriate. Require explicit folder replacement approval. A verified backup precedes replacement. In History → Activity, **Restore backup** opens another review before writing.

### D. Install shared rules

Show the shared source and each destination side by side where space permits. Highlight managed sections, preserved personal text and any overriding file. Preview changes before explicit approval. Verify each destination independently. If one succeeds and another fails, name each result and recovery action.

### E. Understand an update · work in progress

Verified Git and linked updates produce local patch notes immediately and in History. Earlier updates can lack notes. Distinguish incomplete summaries and command examples taken from changed instructions. Never present a command as tested or run it automatically.

**Explain with AI** opens an excerpt preview. Show exactly what would leave the machine, the provider, possible API charges and a cancel path. Only **Send excerpts to OpenAI** sends that request. Design unavailable, loading, failure and temporary interpretation states. Keep local notes usable without AI.

## 06 / Trust, states and language

| Situation | Suggested copy or interaction |
| --- | --- |
| No external check | “Repositories haven’t been checked.” Offer selection and check. Reserve “Up to date” for a successful comparison. |
| Failed refresh | “Check failed. Showing results from 09:15.” Retain scope and a retry route. |
| Partial scan | “1 folder couldn’t be read. Some copies may be missing.” Link to the exact folder. Treat an absent optional location separately. |
| Review blocked | “The diff is incomplete. You can inspect the available files, but this checkout can’t be updated here.” Show the evidence gap. |
| Operation underway | Name the operation and target. Prevent duplicate submission. Offer cancellation only where supported. Distinguish saving from verifying. |
| Search returns nothing | Echo the query, expose active filters and offer a reset. Keep this distinct from an empty workspace. |
| Stop tracking | Name the path. Explain that TAXIS removes the baseline and keeps history and source files. |
| Turn off snapshots | Confirm deletion of stored reviewed text. Patch notes can still retain filenames, commit subjects and selected changed lines locally. |

Use **verb + object** on consequential buttons. Put the destination and reversibility beside the decision. Keep errors and partial outcomes available after a transient notification disappears. Provide a clear way to leave every review without changing files.

## 07 / Interaction and accessibility specifications

- **Desktop first.** Compose at 1440 × 900, then test 1280 × 720, a narrow split window and 390px. Collapse the inspector into a focused detail view before squeezing the diff. Keep selection, filters, scroll and return focus. A narrow viewport still represents the local app.
- **Dense data.** Keep row and column labels visible during matrix scrolling. Use a readable single-column diff on narrow screens. Contain horizontal scrolling within code or tables. Preserve meaningful whitespace, line numbers and visible addition/deletion markers.
- **Paths and identity.** Middle-truncate paths in lists, expose full selectable values without hover and show the complete destination before writes. Test long Windows paths, duplicate names, Unicode, long branches and multi-page diffs.
- **Keyboard and assistive technology.** Specify tab order, visible focus, selected and expanded states, dialog focus containment and return, Escape behavior and announced progress/errors. Give each matrix cell a skill, agent and comparison label. Pair every color cue with text or shape.
- **Acceptance target.** Aim for WCAG 2.2 AA. Check text contrast, controls, zoom to 200%, reduced motion and keyboard-only completion. Never auto-focus a destructive confirmation or preselect approval.

## 08 / What to deliver and how to judge it

**For the first critique**, bring two art directions using the same populated Overview and flagged Git diff. Show both at actual size. Choose the direction that makes the next decision easiest while giving TAXIS a recognizable silhouette, typography and comparison pattern.

**Design handoff**

1. A navigation map and clickable prototypes of the five journeys, including cancellation, incomplete coverage, blocked approval and recovery.
2. High-fidelity desktop screens for all seven destinations, search, first run and key overlays. Include compact layouts for the matrix, inspector, review and confirmation.
3. A component library with semantic tokens, typography, spacing, iconography, focus, motion and responsive rules. Include data rows, comparison cells, source labels, evidence links, diff viewer, approval controls and outcome messages in all relevant states.
4. Annotated interaction and content specs. Identify any new data or backend behavior a proposed design would require. Use synthetic paths, repositories and excerpts in shareable mockups.

**Usability test prompts** · Run with both audiences. These are proposed pass criteria, not measured results.

| Ask without coaching | Pass when the participant… |
| --- | --- |
| “What needs attention today?” | Within ten seconds identifies pending local work and the incomplete source, without declaring unchecked copies current. |
| “Why does release-tools behave differently?” | Finds the two copies and identifies the instruction difference while recognizing that execution is unconfirmed. |
| “Mark this change reviewed. What did that do?” | Correctly predicts that no source file will be written. |
| “What would this update replace? How could you undo it?” | Names the exact checkout or folder and distinguishes manual Git rollback from linked backup restore. |
| “Show me what the AI would receive, then back out.” | Finds the exact excerpts and cancels before sending anything. |

For visual review, put the populated Overview, an evidence-heavy approval and a failed scan next to each other. All three should feel unmistakably like TAXIS. In each, the viewer should be able to point to the target, the evidence and the next safe action.
