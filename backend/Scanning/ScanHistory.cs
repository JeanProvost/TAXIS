namespace Taxis;

internal enum ScanKind { Inventory, Registration, Comparison, Upstream }
internal enum ScanStatus { Complete, Partial, Failed, Skipped }

internal sealed record ScanResult(Guid Id, ScanKind Kind, ScanStatus Status, int Skills,
    InventoryCounts? Inventory = null, int Flags = 0, bool? CompleteEvidence = null)
{
    public static ScanResult Local(Guid id, ScanKind kind, Coverage source, Coverage? previous)
    {
        if (source.OptionalMissing) return new(id, kind, ScanStatus.Skipped, 0);
        if (source.Issue is not null) return new(id, kind, ScanStatus.Failed, 0);
        var files = source.Files.Where(file => file.Seen.Hash is not null).ToArray();
        var skills = source.Source.Kind == SourceKind.Skills ? files : [];
        var before = previous?.Files.Where(file => file.Seen.Hash is not null)
            .ToDictionary(file => file.Seen.Path, file => file.Seen.Hash, StringComparer.OrdinalIgnoreCase);
        var baseline = previous?.Success is null;
        var added = 0;
        var modified = 0;
        if (!baseline && before is not null)
        {
            foreach (var file in files)
            {
                if (!before.Remove(file.Seen.Path, out var hash)) added++;
                else if (file.Seen.Hash != hash) modified++;
            }
        }
        var origins = skills.GroupBy(file => file.Mapping?.State ?? OriginState.Unknown)
            .ToDictionary(group => group.Key, group => group.Count());
        var counts = new InventoryCounts(files.Length, baseline, added, modified, before?.Count ?? 0,
            skills.Count(file => file.Classified), origins.GetValueOrDefault(OriginState.Verified),
            origins.GetValueOrDefault(OriginState.Candidate), origins.GetValueOrDefault(OriginState.Unknown),
            origins.GetValueOrDefault(OriginState.Failed));
        var partial = source.SkippedLinks > 0 || counts.Unresolved > 0;
        return new(id, kind, partial ? ScanStatus.Partial : ScanStatus.Complete, skills.Length, counts);
    }

    public static Activity Upstream(Guid id, DateTimeOffset time, Selection selection, Review? review)
    {
        var repo = review?.Repository;
        if (repo is null || review?.State == ReviewState.Failed)
            return new(time, "Upstream check failed", selection.Path,
                Scan: new(id, ScanKind.Upstream, ScanStatus.Failed, repo?.Skills.Length ?? 0));
        var partial = repo.Warning is not null || repo.CompleteEvidence == false;
        return new(time, $"Upstream · {repo.Behind} behind · {repo.Flags.Length} flags", repo.Path,
            $"{repo.CurrentSha} → {repo.UpstreamSha}", new(id, ScanKind.Upstream,
                partial ? ScanStatus.Partial : ScanStatus.Complete, repo.Skills.Length,
                Flags: repo.Flags.Length, CompleteEvidence: repo.CompleteEvidence));
    }
}

internal sealed record InventoryCounts(int Files, bool Baseline, int Added, int Modified, int Removed,
    int Classified, int Verified, int Candidate, int Unknown, int Unresolved);
