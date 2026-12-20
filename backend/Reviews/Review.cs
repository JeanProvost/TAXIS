namespace Taxis;

internal enum ReviewState
{
    Flagged, Failed, Missing, IncompleteHistory, Detached, Truncated,
    Modified, Diverged, Incoming, Ahead, Current, Unmanaged, Ready
}

internal sealed record ScanRoot(string Agent, string Path, bool Exists);
internal sealed record Review(string Name, string Path, string[] Agents, ReviewState State,
    string Detail, Checkout? Repository = null, Guid? Approval = null)
{
    public static IEnumerable<Review> Build(ScannerReport report, IEnumerable<ScanRoot> roots)
    {
        foreach (var repo in report.Repos)
        {
            var (state, detail) = Describe(repo);
            yield return new Review(PathName(repo.Path), repo.Path, repo.Agents, state, detail, repo);
        }

        foreach (var skill in report.Unmanaged)
            yield return new Review(skill.Name, skill.Path, skill.Agents, ReviewState.Unmanaged,
                "No Git checkout found. Upstream changes cannot be checked.");

        foreach (var root in roots.Where(root => !root.Exists))
            yield return new Review(root.Agent, root.Path, [root.Agent], ReviewState.Missing,
                "The configured directory was absent at scan time.");
    }

    private static string PathName(string path) =>
        System.IO.Path.GetFileName(path.TrimEnd('/', '\\'));

    private static (ReviewState, string) Describe(Checkout repo)
    {
        if (repo.Error is not null)
            return (ReviewState.Failed, repo.Error);
        if (repo.Warning is not null)
            return (ReviewState.IncompleteHistory, repo.Warning);
        if (repo.Branch is null || repo.Behind is null || repo.Ahead is null ||
            repo.CurrentSha is null || repo.UpstreamSha is null || repo.Dirty is null)
            return (ReviewState.Failed, "The scanner returned an incomplete result.");
        if (repo.Branch.Length == 0)
            return (ReviewState.Detached, "Detached HEAD. No active branch to update.");
        if (repo.Files is null && repo.Diffs.Values.Any(lines => lines.LastOrDefault() == "[truncated]"))
            return (ReviewState.Truncated, "Only part of the diff is available for review.");
        if (repo.Flags.Length > 0)
            return (ReviewState.Flagged, "Inspect the matched lines before deciding whether to update.");
        if (repo.Dirty.Value)
            return (ReviewState.Modified, "Local changes are present.");
        if (repo.Ahead > 0 && repo.Behind > 0)
            return (ReviewState.Diverged, "Both local and upstream commits are present.");
        if (repo.Behind > 0)
            return (ReviewState.Incoming, "New upstream commits are available.");
        if (repo.Ahead > 0)
            return (ReviewState.Ahead, "Local commits have not reached upstream.");
        return (ReviewState.Current, "The local and upstream revisions match.");
    }
}
