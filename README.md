# TAXIS

TAXIS is a local Windows dashboard for tracking AI agent skills and instructions across Codex, Claude Code, Hermes, and custom projects. It shows what is installed, what changed on disk, and which upstream updates are available for review.

## How it works

Choose suggested sources or add a skills folder, project folder, or Markdown file from your Windows user directory. The first local scan records a baseline. Later scans show additions, changes, and removals for review. Local scans leave source files untouched. TAXIS stores tracking and review history in `%LOCALAPPDATA%\TAXIS\workspace.json`.

For eligible Git checkouts, you can run an upstream check and review the diffs before approving an update. An ASP.NET Core host serves the React dashboard on your machine.

### Patch notes

Verified Git and linked skill updates show patch notes immediately and under **History → Patch Notes**. TAXIS keeps file names, short commit subjects and selected added and removed SKILL.md lines in local history, even with review snapshots off. Command examples come from changed instructions. Check their context before use. Earlier updates have no retroactive notes.

Local notes work offline. For optional explanations, set `OPENAI_API_KEY` in the TAXIS process environment before starting the server. Select **Explain with AI**, check the preview for sensitive information, then choose **Send excerpts to OpenAI** for that request. TAXIS sends the displayed excerpts to GPT-5.4 mini with storage disabled. API charges may apply. The interpretation appears only in the current view.

## Run locally

On Windows, install the .NET 10 SDK and Node.js 22.12 or newer with npm. From the project root in PowerShell, run:

```powershell
npm.cmd ci
npm.cmd run build
dotnet run
```

Open [TAXIS at 127.0.0.1:5186](http://127.0.0.1:5186), then select sources and run your first scan. Press `Ctrl+C` in PowerShell to stop the server.

Upstream checks also require `python` and `git` on your `PATH` and the Codex `skill-updates` checker at `~/.codex/skills/skill-updates/scripts/check_updates.py`.
