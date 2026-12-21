namespace Taxis;

internal sealed record LinkedBaseline(string Digest, Dictionary<string, string> Files, string? Upstream = null);
internal sealed record LinkedCheck(DateTimeOffset Attempt, DateTimeOffset? Success = null, string? Issue = null,
    string? Commit = null, string? Tree = null, string? Local = null, string? Proposed = null,
    string? Status = null, string? Blocked = null, int Changed = 0, string[]? LocalChanges = null);
internal sealed record LinkedFile(string Path, string? Patch, string? Before, string? After, int? BeforeSize, int? AfterSize);
internal sealed record LinkedResult(string? Commit = null, string? Tree = null, string? Local = null, string? Proposed = null,
    LinkedFile[]? Files = null, Dictionary<string, string>? LocalFiles = null, Dictionary<string, string>? ProposedFiles = null,
    bool MatchesForDisplay = false, string? ReviewIssue = null, string? Error = null, string[]? OutsideReferences = null);
internal sealed record LinkedCommand(string Operation, string Path, string? Repository = null, string? Folder = null,
    string? Commit = null, string? Tree = null, string? Local = null, string? Proposed = null, string? Transaction = null,
    string? Backup = null, string? BackupHash = null);
internal sealed record LinkedRequest(string? Path = null, Guid? Backup = null);
internal sealed record LinkedPreview(Guid? Approval, string Path, SourceLink Link, string Commit, string Tree,
    bool Restore, bool Replacement, LinkedFile[] Files, string? Blocked, string[] OutsideReferences);
internal sealed record LinkedTransaction(Guid Id, string Path, SourceLink Link, string Directory, string Commit, string Tree,
    string Local, string Proposed, LinkedBaseline? PriorBaseline, bool Restore);
internal sealed record LinkedApproval(Guid Id, LinkedCommand Command, SourceLink Link, LinkedBaseline? Baseline, bool Restore,
    PatchNotes? Notes);

internal sealed partial class WorkspaceService
{
    private LinkedApproval? linkedApproval;

    private static bool Within(string path, string root) =>
        path.Equals(root, StringComparison.OrdinalIgnoreCase) ||
        path.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);

    private async Task<(Coverage Row, TrackedFile File, string Staging)> LinkedTargetAsync(
        Workspace workspace, string path, CancellationToken cancellation)
    {
        var (files, index) = Locate(workspace, path);
        var file = files[index];
        var row = workspace.Sources.First(item => item.Files == files);
        var folder = Path.GetDirectoryName(file.Seen.Path) ?? throw new ArgumentException("Missing skill folder.");
        if (file.Link is null || file.LocalOnly)
            throw new ArgumentException("Link an upstream source first.");
        if (row.SkippedLinks != 0 || !Within(folder, row.Source.Path) || folder.Equals(row.Source.Path, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("This skill needs a complete scan and a dedicated folder inside its skills root.");
        if (workspace.Sources.Any(other => other != row && Within(other.Source.Path, folder)) ||
            workspace.Sources.Any(other => other != row && Within(folder, other.Source.Path)))
            throw new ArgumentException("The destination overlaps another registered source.");
        if (inventory.Suggestions.Any(source => source.Kind == SourceKind.Skills && source != row.Source &&
            Within(folder, source.Path)))
            throw new ArgumentException("Register and scan the owning agent's skills root to check this installation.");
        var staging = Path.GetDirectoryName(row.Source.Path) ?? throw new ArgumentException("No staging location on this volume.");
        try
        {
            LocalInventory.CheckDirectory(folder);
            LocalInventory.CheckDirectory(staging);
            var actual = inventory.Classify(row.Source).Describe(file.Seen.Path);
            var origin = await inventory.Resolve(row.Source).ResolveAsync(file.Seen.Path, actual, cancellation);
            if (actual.Kind != "Unknown origin" || origin.Method is "Skill lock" or "Hermes bundle" ||
                origin.State == OriginState.Failed || row.Source.Agent is "Codex cache" or "Claude plugins" ||
                inventory.Suggestions.Any(source => (source.Agent is "Codex cache" or "Claude plugins") &&
                    Within(folder, source.Path) || source.Agent == "Codex" && source.Kind == SourceKind.Skills &&
                    Within(folder, Path.Combine(source.Path, ".system"))))
                throw new ArgumentException("This installation is protected, managed elsewhere, or its owner could not be verified. Use source comparison only.");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ArgumentException("The destination is missing, linked or inaccessible.");
        }
        return (row, file, staging);
    }

    private static LinkedCommand CheckCommand(TrackedFile file) =>
        new("check", file.Seen.Path, file.Link?.Repository, file.Link?.RelativePath);

    public async Task<Workspace> CheckLinkedAsync(string[] paths, CancellationToken cancellation)
    {
        if (paths.Length == 0)
            throw new ArgumentException("Select at least one linked skill.");
        await gate.WaitAsync(cancellation);
        try
        {
            linkedApproval = null;
            var current = Read();
            List<Activity> events = [];
            foreach (var path in paths.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                var (files, index) = Locate(current, path);
                var file = files[index];
                var time = DateTimeOffset.UtcNow;
                try
                {
                    await LinkedTargetAsync(current, path, cancellation);
                    var result = await scanner.LinkedAsync(CheckCommand(file), cancellation);
                    if (result.Error is not null)
                        throw new ArgumentException(result.Error);
                    var check = DescribeLinked(file, result, time);
                    var baseline = result.MatchesForDisplay && result.LocalFiles is { } local && check.Local is { } digest
                        ? file.LinkedBaseline ?? new LinkedBaseline(digest, local, check.Proposed) : file.LinkedBaseline;
                    files[index] = file with { LinkedCheck = check, LinkedBaseline = baseline };
                    events.Add(new(time, "Linked check · " + check.Status, path, check.Commit));
                }
                catch (ArgumentException error)
                {
                    files[index] = file with { LinkedCheck = (file.LinkedCheck ?? new(time)) with { Attempt = time, Issue = error.Message } };
                    events.Add(new(time, "Linked check failed · " + error.Message, path));
                }
            }
            cancellation.ThrowIfCancellationRequested();
            return store.Save(current with { History = [.. events, .. current.History] });
        }
        finally
        {
            gate.Release();
        }
    }

    private static LinkedCheck DescribeLinked(TrackedFile file, LinkedResult result, DateTimeOffset time)
    {
        var baseline = file.LinkedBaseline;
        var localChanged = baseline is not null && result.Local != baseline.Digest;
        string[]? changed = localChanged && result.LocalFiles is { } local && baseline is not null
            ? baseline.Files.Keys.Union(local.Keys).Where(name =>
                baseline.Files.GetValueOrDefault(name) != local.GetValueOrDefault(name)).Order().ToArray() : null;
        var upstreamChanged = baseline is not null && result.Proposed != (baseline.Upstream ?? baseline.Digest);
        var status = localChanged ? "Local changes" : upstreamChanged ? "Update available" :
            result.MatchesForDisplay ? "Matches upstream" : "Differences found";
        var blocked = localChanged ? "Local files have changed since the verified installation. Resolve those edits before updating."
            : result.ReviewIssue ?? (result.MatchesForDisplay && !upstreamChanged && result.Local != result.Proposed
                ? "The only differences are line endings. The verified copy is current." : null);
        return new(time, time, null, result.Commit, result.Tree, result.Local, result.Proposed, status, blocked,
            result.Files?.Length ?? 0, changed);
    }

    public async Task<LinkedPreview> PreviewLinkedAsync(LinkedRequest request, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            linkedApproval = null;
            var current = Read();
            var backup = request.Backup is { } backupId
                ? current.History.Select(item => item.LinkedBackup).FirstOrDefault(item => item?.Id == backupId)
                    ?? throw new ArgumentException("Backup unavailable.")
                : null;
            var (_, file, _) = await LinkedTargetAsync(current, backup?.Path ?? request.Path
                ?? throw new ArgumentException("Select a linked skill."), cancellation);
            var link = file.Link ?? throw new ArgumentException("Source link unavailable.");
            var command = CheckCommand(file);
            if (backup is not null)
            {
                if (link != backup.Link)
                    throw new ArgumentException("The source link has changed since this backup.");
                command = command with
                {
                    Backup = Path.Combine(backup.Directory, "backup"),
                    BackupHash = backup.Local,
                    Commit = backup.Commit,
                    Tree = backup.Tree
                };
            }
            else if (file.LinkedCheck is not { Issue: null, Success: not null })
                throw new ArgumentException("Check for updates before opening a review.");
            var result = await scanner.LinkedAsync(command, cancellation);
            if (result.Error is not null)
                throw new ArgumentException(result.Error);
            var check = DescribeLinked(file, result, DateTimeOffset.UtcNow);
            var blocked = current.PendingLinked is not null ? "Resolve the interrupted linked update before making another change."
                : backup is not null ? result.Local != backup.Proposed
                    ? "Files have changed since the update. The backup cannot replace them." : result.ReviewIssue
                : file.LinkedCheck is { } previous && (check.Commit != previous.Commit || check.Tree != previous.Tree ||
                    check.Local != previous.Local || check.Proposed != previous.Proposed)
                    ? "The source or installation changed after checking. Check again." : check.Blocked;
            var replacement = backup is null && file.LinkedBaseline is null;
            var files = result.Files ?? [];
            if (blocked is null && files.Length > 0)
            {
                if (result.Local is null || result.Proposed is null || result.Commit is null || result.Tree is null ||
                    result.ProposedFiles is null)
                    throw new ArgumentException("The folder review is incomplete.");
                linkedApproval = new(Guid.NewGuid(), command with
                {
                    Operation = "apply",
                    Commit = result.Commit,
                    Tree = result.Tree,
                    Local = result.Local,
                    Proposed = result.Proposed
                }, link, backup is null ? new(result.Proposed, result.ProposedFiles) : backup.PriorBaseline, backup is not null,
                    backup is null ? PatchNotes.FromLinked(file.Seen.Path, files, result.OutsideReferences ?? []) : null);
            }
            return new(linkedApproval?.Id, file.Seen.Path, link, check.Commit ?? "", check.Tree ?? "", backup is not null,
                replacement, files, blocked, result.OutsideReferences ?? []);
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<AppliedChange> ApplyLinkedAsync(Confirmation confirmation, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var approval = linkedApproval;
            InvalidatePreviews();
            if (approval is null || approval.Id != confirmation.Approval || !confirmation.Confirmed || !confirmation.FlagsAcknowledged)
                throw new ArgumentException("A current review and explicit confirmation are required.");
            var current = Read();
            if (current.PendingLinked is not null)
                throw new ArgumentException("Resolve the interrupted linked update before making another change.");
            var command = approval.Command;
            var (row, file, staging) = await LinkedTargetAsync(current, command.Path, cancellation);
            if (file.Link != approval.Link)
                throw new ArgumentException("The source link changed. Review again.");
            var directory = Path.Combine(staging, ".taxis-linked-" + approval.Id.ToString("N"));
            if (current.Sources.Any(item => Within(directory, item.Source.Path) || Within(item.Source.Path, directory)))
                throw new ArgumentException("Backup storage overlaps a registered source.");
            var transaction = new LinkedTransaction(approval.Id, command.Path, approval.Link, directory,
                command.Commit ?? "", command.Tree ?? "", command.Local ?? "", command.Proposed ?? "", file.LinkedBaseline, approval.Restore);
            cancellation.ThrowIfCancellationRequested();
            current = store.Save(current with { PendingLinked = transaction });
            string? issue;
            try
            {
                issue = (await scanner.LinkedAsync(command with { Transaction = directory }, CancellationToken.None)).Error;
            }
            catch (ArgumentException error)
            {
                issue = error.Message;
            }
            if (issue is not null)
                return await RecoverLinkedAsync(current, transaction, issue);

            var (files, index) = Locate(current, command.Path);
            files[index] = file with { LinkedBaseline = approval.Baseline, LinkedCheck = null, Compared = null };
            var activity = new Activity(DateTimeOffset.UtcNow, approval.Restore ? "Backup restored and verified" : "Linked skill updated and verified",
                command.Path, TransactionEvidence(transaction), LinkedBackup: transaction, Notes: approval.Notes);
            current = store.Save(current with { PendingLinked = null, History = [activity, .. current.History] });
            List<FileObservation>? snapshots = current.SaveSnapshots ? [] : null;
            current.Sources[Array.IndexOf(current.Sources, row)] = await ScanSourceAsync(row.Source, row, snapshots, CancellationToken.None);
            return new(store.Save(current, snapshots), [activity]);
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task RecoverPendingLinkedAsync()
    {
        await gate.WaitAsync();
        try
        {
            var current = Read();
            if (current.PendingLinked is { } pending)
                await RecoverLinkedAsync(current, pending, "Application stopped before the transaction was recorded.");
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<AppliedChange> RecoverLinkedAsync(Workspace workspace, LinkedTransaction pending, string reason)
    {
        string? issue;
        try
        {
            issue = (await scanner.LinkedAsync(new("recover", pending.Path, Local: pending.Local, Proposed: pending.Proposed,
                Transaction: pending.Directory), CancellationToken.None)).Error;
        }
        catch (ArgumentException error)
        {
            issue = error.Message;
        }
        var action = issue is null ? "Linked change failed · " + reason : "Linked recovery requires attention · " + issue;
        var activity = new Activity(DateTimeOffset.UtcNow, action, pending.Path, TransactionEvidence(pending));
        return new(store.Save(workspace with
        {
            PendingLinked = issue is null ? null : pending,
            History = [activity, .. workspace.History]
        }), [activity]);
    }

    private static string TransactionEvidence(LinkedTransaction transaction) =>
        $"{transaction.Link.Repository} · {transaction.Link.RelativePath} · {transaction.Commit} · {transaction.Directory}";
}
