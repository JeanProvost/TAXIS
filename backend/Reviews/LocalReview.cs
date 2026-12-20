using System.Text;

namespace Taxis;

internal sealed record SnapshotPreference(bool Enabled);
internal sealed record LocalComparison(bool PreviousPresent, bool CurrentPresent, string? Previous, string? Current,
    string? PreviousSource, string? EditRestriction);
internal sealed record MarkdownDraft(Guid Revision, string? Text);
internal sealed record MarkdownPreview(Guid Approval, string Before, string After);
internal sealed record MarkdownConfirmation(Guid Approval, bool Confirmed);

internal sealed partial class WorkspaceService
{
    private sealed record LocalTarget(Coverage Coverage, int Index)
    {
        public TrackedFile File => Coverage.Files[Index];
    }

    private sealed record PendingMarkdown(Guid Approval, Guid Revision, byte[] Bytes);
    private PendingMarkdown? markdownEdit;

    public async Task<Workspace> SetSnapshotsAsync(SnapshotPreference preference, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            return store.Save(Read() with { SaveSnapshots = preference.Enabled });
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<LocalComparison> LocalComparisonAsync(Guid revision, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var workspace = Read();
            var target = LocateRevision(workspace, revision);
            var file = target.File;
            var disk = await ReadCheckedAsync(target, true, cancellation);
            var current = LocalInventory.ReviewText(disk.Content);
            string? previous = null;
            string? source = null;
            if (file.Reviewed is { } hash)
            {
                previous = file.Pending && workspace.SaveSnapshots ? store.ReadSnapshot(hash) : null;
                if (previous is not null)
                    source = "Reviewed snapshot";
                else if (!file.Pending)
                    previous = current;
                else if (inventory.Checkout(file.Seen.Path) is { } checkout)
                {
                    previous = await SourceResolver.ReadReviewedAsync(checkout, file.Seen.Path, target.Coverage.Source.Kind,
                        hash, cancellation);
                    if (previous is not null)
                        source = "Verified against the reviewed hash in local Git";
                }
            }
            return new(file.Reviewed is not null, file.Seen.Hash is not null, previous, current, source,
                EditRestriction(workspace, target, current));
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<MarkdownPreview> PreviewMarkdownAsync(MarkdownDraft draft, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var workspace = Read();
            var target = LocateRevision(workspace, draft.Revision);
            var disk = await ReadCheckedAsync(target, true, cancellation);
            var before = EditableText(workspace, target, disk);
            if (draft.Text is null || draft.Text.Length > LocalInventory.ReviewByteLimit || HasManagedMarkers(draft.Text))
                throw new ArgumentException("Enter Markdown within the review limit and without managed markers.");

            var newline = before.Contains("\r\n", StringComparison.Ordinal) ? "\r\n" : "\n";
            var after = draft.Text.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n')
                .Replace("\n", newline, StringComparison.Ordinal);
            var bytes = LocalInventory.ReviewBytes(after)
                ?? throw new ArgumentException("The replacement must fit within 128 KiB and 4,096 lines of UTF-8 text.");
            if (disk.Content.AsSpan().StartsWith(Encoding.UTF8.Preamble))
                bytes = [.. Encoding.UTF8.Preamble, .. bytes];
            if (bytes.Length > LocalInventory.ReviewByteLimit)
                throw new ArgumentException("The replacement must fit within 128 KiB.");
            if (LocalInventory.Hash(bytes) == disk.Seen.Hash)
                throw new ArgumentException("The draft has no changes.");

            var approval = Guid.NewGuid();
            markdownEdit = new(approval, draft.Revision, bytes);
            return new(approval, before, after);
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<Workspace> SaveMarkdownAsync(MarkdownConfirmation confirmation, CancellationToken cancellation)
    {
        if (!confirmation.Confirmed)
            throw new ArgumentException("Explicit confirmation is required.");
        await gate.WaitAsync(cancellation);
        try
        {
            if (markdownEdit is not { } edit || edit.Approval != confirmation.Approval)
                throw new ArgumentException("This edit preview is stale. Preview the edit again.");
            markdownEdit = null;

            var workspace = Read();
            var target = LocateRevision(workspace, edit.Revision);
            var disk = await ReadCheckedAsync(target, true, cancellation);
            EditableText(workspace, target, disk);
            var path = disk.Seen.Path;
            await ReplaceMarkdownAsync(path, disk.Seen.Hash, edit.Bytes, cancellation);

            // Finish recording the write even if the browser disconnects.
            InvalidatePreviews();
            var expected = LocalInventory.Hash(edit.Bytes);
            var verified = true;
            for (var index = 0; index < workspace.Sources.Length; index++)
            {
                var row = workspace.Sources[index];
                if (!row.Files.Any(file => SamePath(file.Seen.Path, path)))
                    continue;
                var recorded = await ScanSourceAsync(row.Source, row, null, CancellationToken.None);
                var fileIndex = Array.FindIndex(recorded.Files, file => SamePath(file.Seen.Path, path));
                if (fileIndex >= 0)
                {
                    var file = recorded.Files[fileIndex];
                    recorded.Files[fileIndex] = file with { SavedForReview = true, Revision = Guid.NewGuid() };
                    verified &= recorded.Issue is null && file.Seen.Hash == expected;
                }
                else
                    verified = false;
                workspace.Sources[index] = recorded;
            }
            var entry = new Activity(DateTimeOffset.UtcNow, verified ? "Markdown saved" : "Markdown saved · rescan needed", path, expected);
            return store.Save(workspace with { History = [entry, .. workspace.History] });
        }
        finally
        {
            gate.Release();
        }
    }

    private static async Task ReplaceMarkdownAsync(string path, string? expected, byte[] bytes, CancellationToken cancellation)
    {
        var temporary = $"{path}.{Guid.NewGuid():N}.tmp";
        try
        {
            LocalInventory.CheckDirectory(Path.GetDirectoryName(path) ?? throw new IOException());
            await using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                await output.WriteAsync(bytes, cancellation);
            LocalInventory.CheckDirectory(Path.GetDirectoryName(path) ?? throw new IOException());
            LocalInventory.RejectLink(File.GetAttributes(path));
            await using var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            var current = await LocalInventory.ReadBoundedAsync(source, cancellation);
            if (current is null || LocalInventory.Hash(current) != expected)
                throw new ArgumentException("The file changed after the preview. Scan again before editing.");
            cancellation.ThrowIfCancellationRequested();
            File.Replace(temporary, path, null);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ArgumentException("Could not replace the Markdown file. Check the path and permissions, then scan again.");
        }
        finally
        {
            File.Delete(temporary);
        }
    }

    private static LocalTarget LocateRevision(Workspace workspace, Guid revision)
    {
        foreach (var coverage in workspace.Sources)
        {
            var index = Array.FindIndex(coverage.Files, file => file.Revision == revision);
            if (index >= 0 && coverage.Issue is null)
                return new(coverage, index);
        }
        throw new ArgumentException("Revision unavailable. Scan again before reviewing.");
    }

    private static async Task<FileObservation> ReadCheckedAsync(LocalTarget target, bool capture, CancellationToken cancellation)
    {
        try
        {
            var disk = await LocalInventory.ReadCurrentAsync(target.Coverage.Source, target.File.Seen.Path, capture, cancellation);
            if (disk.Seen != target.File.Seen)
                throw new ArgumentException("The file changed since the last scan. Scan again before continuing.");
            return disk;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or DecoderFallbackException)
        {
            throw new ArgumentException("The file could not be checked. Scan again before continuing.");
        }
    }

    private string EditableText(Workspace workspace, LocalTarget target, FileObservation disk)
    {
        var text = LocalInventory.ReviewText(disk.Content);
        return EditRestriction(workspace, target, text) is { } reason
            ? throw new ArgumentException(reason)
            : text ?? throw new ArgumentException("Current text is unavailable.");
    }

    private string? EditRestriction(Workspace workspace, LocalTarget target, string? text)
    {
        var path = target.File.Seen.Path;
        var kind = target.Coverage.Source.Kind;
        if (kind is SourceKind.Core or SourceKind.Global || text is not null && HasManagedMarkers(text))
            return "Shared rules use the installation preview in Instructions.";
        if (target.File.Installation?.Version is not null && target.Coverage.Source.Agent == "Codex cache")
            return "Codex manages this cache. Update the plugin in Codex.";
        if (target.File.Installation?.Version is not null && target.Coverage.Source.Agent == "Claude plugins")
            return "Claude Code manages this cache. Update the plugin in Claude Code.";
        if (target.File.Installation?.Kind == "Bundled")
            return "The agent supplies this bundled skill. Update it through the agent.";
        if (target.File.Installation?.Kind == "Git managed")
            return "This skill is managed in its Git checkout. Review upstream updates from that checkout.";
        if (kind == SourceKind.Skills || inventory.ManagedMarkdown(workspace, path))
            return "This location is read-only in TAXIS. Make changes through the source or its installation manager.";
        if (target.File.Seen.Hash is null)
            return "The file is absent.";
        if (text is null)
            return "Editing requires UTF-8 text within 128 KiB and 4,096 lines.";
        var withoutCrlf = text.Replace("\r\n", "", StringComparison.Ordinal);
        if (withoutCrlf.Contains('\r') || text.Contains("\r\n", StringComparison.Ordinal) && withoutCrlf.Contains('\n'))
            return "This file uses mixed or unsupported line endings. Edit it in your own editor.";
        return null;
    }

    private static bool HasManagedMarkers(string text) =>
        text.Contains(LocalInventory.Begin, StringComparison.Ordinal) || text.Contains(LocalInventory.End, StringComparison.Ordinal);

    private static bool SamePath(string left, string right) => left.Equals(right, StringComparison.OrdinalIgnoreCase);
}
