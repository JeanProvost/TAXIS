namespace Taxis;

internal sealed record TrackedFile(Observation Seen, string? Reviewed, string? ReviewedBlock, Guid Revision,
    string? MatchedCore = null, string? ReviewedPersonal = null, InstallationInfo? Installation = null,
    Origin? Origin = null, SourceLink? Link = null, Comparison? Compared = null, bool SavedForReview = false,
    bool LocalOnly = false, LinkedBaseline? LinkedBaseline = null, LinkedCheck? LinkedCheck = null)
{
    public bool Classified => Installation is { Kind: not "Unknown origin" };
    public bool Pending => Seen.Hash != Reviewed || SavedForReview;
    public Origin? Mapping => Link is null || Origin is { State: OriginState.Verified } &&
        Origin.Repository == Link.Repository && Origin.RelativePath == Link.RelativePath ? Origin
        : new(OriginState.Candidate, "Manual link", Origin is { Repository: not null } &&
            (Origin.Repository != Link.Repository || Origin.RelativePath != Link.RelativePath)
                ? $"Linked by you. Conflicts with local evidence: {Origin.Method}, {Origin.Repository}."
                : "Linked by you. No installation record confirms it.", Link.Repository, Link.RelativePath);
    public TrackedFile Acknowledge() => this with
    {
        Reviewed = Seen.Hash,
        ReviewedBlock = Seen.BlockHash,
        ReviewedPersonal = Seen.PersonalHash,
        SavedForReview = false
    };
}

internal sealed record Coverage(Source Source, DateTimeOffset Attempt, DateTimeOffset? Success,
    string? Issue, int SkippedLinks, TrackedFile[] Files, SkippedLink[]? Links = null, bool OptionalMissing = false);
internal sealed record Activity(DateTimeOffset Time, string Action, string Path, string? Hash = null, ScanResult? Scan = null,
    LinkedTransaction? LinkedBackup = null, PatchNotes? Notes = null);
internal sealed record Workspace(Coverage[] Sources, Activity[] History, bool SaveSnapshots = false, LinkedTransaction? PendingLinked = null)
{
    public static Workspace Empty => new([], []);
}

internal sealed record Registration(string Path, SourceKind Kind);
internal sealed record Removal(string Path);

internal sealed partial class WorkspaceService(LocalInventory inventory, WorkspaceStore store, UpstreamScanner scanner)
{
    private readonly SemaphoreSlim gate = new(1, 1);

    public Workspace Read() => store.Load();

    public Task<ProjectInspection> InspectAsync(ProjectRequest request, CancellationToken cancellation) =>
        ProjectInspection.ReadAsync(Read(), request, cancellation);

    public async Task<Workspace> ReviewLessonAsync(LessonReview request, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            var inspection = await ProjectInspection.ReadAsync(current, request.Scope, cancellation);
            var lesson = inspection.Lessons.FirstOrDefault(item => item.Hash == request.Hash)
                ?? throw new ArgumentException("Lesson changed. Inspect this project again.");
            if (current.History.Any(item => item.Action == "Lesson reviewed" && item.Hash == lesson.Hash))
                return current;
            var entry = new Activity(DateTimeOffset.UtcNow, "Lesson reviewed", lesson.Path, lesson.Hash);
            return store.Save(current with { History = [entry, .. current.History] });
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<UpstreamResult> UpstreamAsync(Selection[] selected, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            var report = await scanner.RunAsync(current, selected, cancellation);
            approvals.Clear();
            artifacts.Clear();
            report = KeepArtifacts(report);
            var time = DateTimeOffset.UtcNow;
            var reviews = Review.Build(report, [])
                .Select(item => selected.Length == 0 && item.Repository is { Error: null }
                    ? item with { State = ReviewState.Ready, Detail = "Ready to check" } : OfferUpdate(current, item))
                .OrderByDescending(item => item.Repository?.Flags.Length > 0)
                .ThenByDescending(item => item.State == ReviewState.Failed)
                .ThenByDescending(item => item.Repository?.Behind).ToArray();
            if (selected.Length > 0)
            {
                cancellation.ThrowIfCancellationRequested();
                var id = Guid.NewGuid();
                var events = selected.DistinctBy(item => item.Path, StringComparer.OrdinalIgnoreCase)
                    .Select(item => ScanResult.Upstream(id, time, item, reviews.FirstOrDefault(review =>
                        review.Path.Equals(item.Path, StringComparison.OrdinalIgnoreCase))));
                current = store.Save(current with { History = [.. events, .. current.History] });
            }
            return new(time, reviews, report.Errors, current.History);
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<Workspace> ForgetAsync(string path, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            InvalidatePreviews();
            return store.Save(current with { Sources = current.Sources.Where(item => item.Source.Path != path).ToArray() });
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<Workspace> ScanAsync(Registration[]? additions, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            InvalidatePreviews();
            var sources = current.Sources.ToDictionary(item => item.Source.Path, StringComparer.OrdinalIgnoreCase);
            var discovered = inventory.Suggestions.ToDictionary(item => item.Path, StringComparer.OrdinalIgnoreCase);
            var targets = (additions is null
                ? current.Sources.Select(item => discovered.TryGetValue(item.Source.Path, out var known)
                    && known.Kind == item.Source.Kind ? known : item.Source)
                : additions.Select(item => inventory.Register(item.Path, item.Kind))).ToList();
            if (additions is not null && targets.Any(item => item.Kind is SourceKind.Core or SourceKind.Global))
                targets.AddRange(current.Sources.Select(item => item.Source)
                    .Where(item => item.Kind is SourceKind.Core or SourceKind.Global));
            var id = Guid.NewGuid();
            var kind = additions is null ? ScanKind.Inventory : ScanKind.Registration;
            List<Activity> events = [];
            List<FileObservation>? snapshots = current.SaveSnapshots ? [] : null;
            foreach (var target in targets.Distinct())
            {
                sources.TryGetValue(target.Path, out var previous);
                if (previous is not null && previous.Source.Kind != target.Kind)
                    throw new ArgumentException("This path is already tracked under a different type.");
                var result = await ScanSourceAsync(target, previous, snapshots, cancellation);
                sources[target.Path] = result;
                var action = result.OptionalMissing ? "Optional source absent" :
                    result.Issue ?? (previous?.Success is null ? "Baseline" : "Scanned");
                events.Add(new(result.Attempt, action, target.Path, Scan: ScanResult.Local(id, kind, result, previous)));
            }
            cancellation.ThrowIfCancellationRequested();
            if (targets.Any(item => item.Kind == SourceKind.Core))
                RecordMatches(sources.Values);
            return store.Save(current with { Sources = [.. sources.Values], History = [.. events, .. current.History] }, snapshots);
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task<Workspace> ReviewAsync(Guid revision, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            var current = Read();
            var target = LocateRevision(current, revision);
            if (!target.File.Pending)
                throw new ArgumentException("This revision has already been reviewed.");
            var disk = await ReadCheckedAsync(target, current.SaveSnapshots, cancellation);
            var reviewed = target.File.Acknowledge() with { Revision = Guid.NewGuid() };
            target.Coverage.Files[target.Index] = reviewed;
            var entry = new Activity(DateTimeOffset.UtcNow, "Reviewed", reviewed.Seen.Path, reviewed.Seen.Hash);
            return store.Save(current with { History = [entry, .. current.History] }, current.SaveSnapshots ? [disk] : null);
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<Coverage> ScanSourceAsync(Source source, Coverage? previous, List<FileObservation>? snapshots,
        CancellationToken cancellation)
    {
        var now = DateTimeOffset.UtcNow;
        try
        {
            var result = await inventory.ReadAsync(source, snapshots is not null, cancellation);
            var skills = source.Kind == SourceKind.Skills ? inventory.Classify(source) : null;
            if (skills is not null) await skills.ReadCodexAsync(cancellation);
            var resolver = inventory.Resolve(source);
            if (result.Items is [{ Seen.Hash: null }] && previous?.Success is null)
                return Failure("File missing");
            var before = (previous?.Files ?? []).ToDictionary(file => file.Seen.Path, StringComparer.OrdinalIgnoreCase);
            List<TrackedFile> files = [];
            foreach (var observation in result.Items)
            {
                var item = observation.Seen;
                before.Remove(item.Path, out var old);
                var file = Observe(item, old);
                if (skills is not null)
                {
                    var installation = skills.Describe(item.Path);
                    var origin = await resolver.ResolveAsync(item.Path, installation, cancellation);
                    if (origin.State == OriginState.Failed && old?.Origin is { Repository: not null } last)
                        origin = last with { State = origin.State, Evidence = origin.Evidence + ". Showing the last resolved source." };
                    file = file with { Installation = installation, Origin = origin };
                    if (old?.Mapping?.Repository != file.Mapping?.Repository || old?.Mapping?.RelativePath != file.Mapping?.RelativePath)
                        file = file with { Compared = null };
                }
                files.Add(previous?.Success is null ? file.Acknowledge() : file);
            }
            foreach (var old in before.Values)
            {
                // A partial traversal cannot prove that a previously seen file disappeared.
                var excluded = result.SkippedLinks.Any(link =>
                    old.Seen.Path.Equals(link.Path, StringComparison.OrdinalIgnoreCase) ||
                    old.Seen.Path.StartsWith(link.Path + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase));
                if (excluded)
                    return Failure("A tracked path is now linked") with { Links = [.. result.SkippedLinks], SkippedLinks = result.SkippedLinks.Count };
                files.Add(Observe(new(old.Seen.Path, null), old));
            }
            if (snapshots is not null && result.SkippedLinks.Count == 0)
                snapshots.AddRange(result.Items.Zip(files)
                    .Where(pair => !pair.Second.Pending && pair.First.Content is not null).Select(pair => pair.First));
            return new(source, now, DateTimeOffset.UtcNow, null, result.SkippedLinks.Count,
                files.Where(file => file.Seen.Hash is not null || file.Pending || file.Seen.Path == source.Path).ToArray(),
                [.. result.SkippedLinks]);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Text.DecoderFallbackException)
        {
            if (error is FileNotFoundException or DirectoryNotFoundException && previous?.Success is null &&
                inventory.OptionalLegacy(source))
                return new(source, now, null, null, 0, [], OptionalMissing: true);
            return Failure(error is DirectoryNotFoundException ? "Folder missing" : "Could not read source");
        }

        Coverage Failure(string reason) => new(source, now, previous?.Success, reason,
            previous?.SkippedLinks ?? 0, previous?.Files ?? [], previous?.Links);
    }

    private static void RecordMatches(IEnumerable<Coverage> sources)
    {
        var core = sources.FirstOrDefault(row => row.Source.Kind == SourceKind.Core && row.Issue is null)
            ?.Files.FirstOrDefault()?.Seen.Hash;
        if (core is null)
            return;
        foreach (var target in sources.Where(row => row.Source.Kind == SourceKind.Global && row.Issue is null))
        {
            if (target.Files is [var file] && file.Seen.BlockHash == core)
                target.Files[0] = file with { MatchedCore = core };
        }
    }

    private static TrackedFile Observe(Observation item, TrackedFile? old) =>
        old is null ? new(item, null, null, Guid.NewGuid())
            : old.Seen == item ? old : old with { Seen = item, Revision = Guid.NewGuid() };
}
