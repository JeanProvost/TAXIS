namespace Taxis;

internal sealed record LinkRequest(string Path, string? Repository = null, string? RelativePath = null, bool LocalOnly = false);

internal sealed partial class WorkspaceService
{
    public async Task<Workspace> LinkAsync(LinkRequest request, CancellationToken cancellation)
    {
        SourceLink? link = null;
        if (request.Repository is not null)
            link = new(scanner.Accept(request.Repository.Trim())
                    ?? throw new ArgumentException("Enter an HTTPS repository address without credentials, query or fragment."),
                SourceResolver.RelativeFolder(request.RelativePath)
                    ?? throw new ArgumentException("Enter the skill folder relative to the repository root, such as skills/example."));
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            var (files, index) = Locate(current, request.Path);
            var file = files[index];
            if (file.Origin?.Method == "Git checkout" && file.Origin.State != OriginState.Unknown)
                throw new ArgumentException("This file belongs to a Git checkout. Its source comes from that checkout.");
            if (link != file.Link || request.LocalOnly != file.LocalOnly)
                linkedApproval = null;
            files[index] = file with
            {
                Link = link,
                LocalOnly = link is null && request.LocalOnly,
                Compared = link == file.Link ? file.Compared : null,
                LinkedBaseline = link == file.Link ? file.LinkedBaseline : null,
                LinkedCheck = link == file.Link ? file.LinkedCheck : null
            };
            var entry = new Activity(DateTimeOffset.UtcNow, link is not null ? "Source linked" :
                request.LocalOnly ? "Marked local-only" : "Source link removed", file.Seen.Path,
                link is null ? null : $"{link.Repository} · {link.RelativePath}");
            return store.Save(current with { History = [entry, .. current.History] });
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<Workspace> CompareAsync(Selection[] selected, CancellationToken cancellation)
    {
        if (selected.Length == 0)
            throw new ArgumentException("Select at least one linked skill.");
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            var targets = selected.DistinctBy(item => item.Path, StringComparer.OrdinalIgnoreCase).Select(item =>
            {
                var (files, index) = Locate(current, item.Path);
                if (files[index].Mapping is not { Comparable: true, Repository: { } repository, RelativePath: { } folder } ||
                    repository != item.Remote)
                    throw new ArgumentException("The source mapping changed. Scan again before comparing.");
                return new CompareTarget(files[index].Seen.Path, files[index].Seen.Hash, repository, folder);
            }).ToArray();
            var results = await scanner.CompareAsync(targets, cancellation);
            var time = DateTimeOffset.UtcNow;
            var id = Guid.NewGuid();
            List<Activity> events = [];
            foreach (var target in targets)
            {
                var (files, index) = Locate(current, target.Path);
                var file = files[index];
                var result = results.FirstOrDefault(item => item.Path == target.Path);
                var compared = result is { Error: null, Commit: not null }
                    ? new Comparison(time, null, time, result.Commit, Outcome(file.Mapping, result), file.Seen.Hash, result.Changed, result.Files)
                    : (file.Compared ?? new(time, null)) with { Attempt = time, Issue = result?.Error ?? "The comparison returned no result." };
                files[index] = file with { Compared = compared };
                events.Add(new(time, compared.Issue is null ? "Compared · " + compared.Outcome : "Comparison failed · " + compared.Issue,
                    target.Path, compared.Issue is null ? compared.Commit : null,
                    new(id, ScanKind.Comparison, compared.Issue is null ? ScanStatus.Complete : ScanStatus.Failed, 1)));
            }
            cancellation.ThrowIfCancellationRequested();
            return store.Save(current with { History = [.. events, .. current.History] });
        }
        finally
        {
            gate.Release();
        }
    }

    private static string Outcome(Origin? mapping, CompareResult result) =>
        result.Changed == 0 ? "Matches upstream"
        : mapping?.Fingerprint is null ? "Differs from upstream"
        : mapping.Fingerprint == result.Tree ? "Local copy changed · upstream unchanged"
        : mapping.State == OriginState.Verified ? "Upstream changed since install"
        : "Differs from upstream";

    private static (TrackedFile[] Files, int Index) Locate(Workspace workspace, string path)
    {
        foreach (var row in workspace.Sources.Where(row => row.Source.Kind == SourceKind.Skills && row.Issue is null))
        {
            var index = Array.FindIndex(row.Files, file => file.Seen.Hash is not null &&
                file.Seen.Path.Equals(path, StringComparison.OrdinalIgnoreCase));
            if (index >= 0) return (row.Files, index);
        }
        throw new ArgumentException("Skill unavailable. Scan again first.");
    }
}
