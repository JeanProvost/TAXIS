namespace Taxis;

internal sealed record Confirmation(Guid Approval, bool Confirmed, bool FlagsAcknowledged);
internal sealed record AppliedChange(Workspace Workspace, Activity[] Outcomes);

internal sealed partial class WorkspaceService
{
    private readonly Dictionary<Guid, Checkout> approvals = [];
    private RulePreview? rulePreview;

    private void InvalidatePreviews()
    {
        approvals.Clear();
        artifacts.Clear();
        rulePreview = null;
        markdownEdit = null;
        linkedApproval = null;
    }

    private Review OfferUpdate(Workspace workspace, Review item)
    {
        var repo = item.Repository;
        if (repo?.Evidence is null || repo.Blocked is not null || repo.Error is not null || repo.Artifact is null ||
            repo.Dirty != false || repo.Behind is not > 0 || repo.Ahead != 0 ||
            repo.CurrentSha is null || repo.UpstreamSha is null || repo.Remote is null)
            return item;
        if (workspace.Sources.Any(row => row.Source.Kind == SourceKind.Project &&
            row.Source.Path.Equals(repo.Path, StringComparison.OrdinalIgnoreCase)))
            return item with { Repository = repo with { Blocked = "Registered project checkouts cannot be updated as skills." } };
        var id = Guid.NewGuid();
        approvals.Add(id, repo);
        return item with { Approval = id };
    }

    public async Task<RulePreview> PreviewRulesAsync(CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            rulePreview = null;
            rulePreview = await RuleInstall.PreviewAsync(inventory, Read(), cancellation);
            return rulePreview;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Text.DecoderFallbackException)
        {
            throw new ArgumentException("Check both destinations and core.md. All must be readable UTF-8 files without links.");
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<AppliedChange> ApplyAsync(Confirmation confirmation, bool rules, CancellationToken cancellation)
    {
        if (!confirmation.Confirmed)
            throw new ArgumentException("Explicit confirmation is required.");
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            Activity[] outcomes;
            if (rules && rulePreview is { } preview && preview.Approval == confirmation.Approval)
            {
                InvalidatePreviews();
                try
                {
                    outcomes = await RuleInstall.InstallAsync(inventory, current, preview);
                }
                catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException)
                {
                    outcomes = preview.Targets.Select(target => new Activity(DateTimeOffset.UtcNow,
                        "Installation refused · preview changed or inaccessible", target.Path, target.From)).ToArray();
                }
            }
            else if (!rules && approvals.Remove(confirmation.Approval, out var repo) && repo.Remote is not null &&
                repo.Artifact is { } id && artifacts.TryGetValue(id, out var artifact))
            {
                if (repo.Flags.Length > 0 && !confirmation.FlagsAcknowledged)
                    throw new ArgumentException("Acknowledge the flags and fetch a new review.");
                var notes = PatchNotes.FromCheckout(repo, artifact);
                InvalidatePreviews();
                outcomes = [await UpdateAsync(current, repo, notes)];
            }
            else
                throw new ArgumentException("This approval is stale. Review a new preview.");

            // Complete verification and history even if the browser disconnects after approval.
            var saved = store.Save(current with { History = [.. outcomes, .. current.History] });
            var sources = saved.Sources;
            List<FileObservation>? snapshots = saved.SaveSnapshots ? [] : null;
            for (var index = 0; index < sources.Length; index++)
            {
                var row = sources[index];
                if (rules ? row.Source.Kind is SourceKind.Core or SourceKind.Global :
                    row.Source.Kind == SourceKind.Skills && row.Files.Any(file =>
                        file.Seen.Path.StartsWith(outcomes[0].Path + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)))
                    sources[index] = await ScanSourceAsync(row.Source, row, snapshots, CancellationToken.None);
            }
            if (rules)
                RecordMatches(sources);
            return new(store.Save(saved, snapshots), outcomes);
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<Activity> UpdateAsync(Workspace current, Checkout repo, PatchNotes notes)
    {
        var outcome = "Update unverified · inspect checkout before retrying";
        try
        {
            var report = await scanner.RunAsync(current,
                [new(repo.Path, repo.Remote ?? throw new ArgumentException("No remote."))],
                CancellationToken.None, repo.Evidence);
            if (report.Repos is [var result] && result.Path == repo.Path)
            {
                if (result.Applied && result.Evidence == repo.Evidence)
                    outcome = "Updated and verified";
                else if (result.Blocked is not null)
                    outcome = "Update refused · " + result.Blocked;
            }
        }
        catch (ArgumentException)
        {
            // A lost subprocess result cannot establish whether Git advanced the checkout.
        }
        var revisions = outcome == "Updated and verified" ? $"{repo.CurrentSha} → {repo.UpstreamSha}" :
            $"Reviewed {repo.CurrentSha} · requested {repo.UpstreamSha}";
        return new(DateTimeOffset.UtcNow, outcome, repo.Path, revisions, Notes: outcome == "Updated and verified" ? notes : null);
    }
}
