namespace Taxis;

internal sealed record SkillNote(string Name, string Change, int Files, string[] Paths, string[] Added, string[] Removed,
    bool? PermissionsChanged = null, string? Move = null);
internal sealed record PatchNotes(SkillNote[] Skills, string[] Commits, int Flags, int OutsideReferences, bool Partial)
{
    // Retain short excerpts from the approved diff, never whole patches or script bodies.
    private static string[] Excerpts(IEnumerable<PageRow> rows, string change) =>
        [.. rows.Where(row => row.Change == change && !row.Continued && row.Text.Length is > 1 and <= 241)
            .Select(row => row.Text[1..].Trim()).Where(line => line.Length > 2 && line is not "---" and not "```")
            .Distinct().OrderByDescending(line => line.Contains("`/") || line.StartsWith("description:") ||
                line.StartsWith("allowed-tools:")).Take(6)];

    private static int Priority(string path) => Path.GetFileName(path) == "SKILL.md" ? 0 :
        Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".py" or ".js" or ".mjs" or ".cjs" or ".ts" or ".sh" or ".ps1" or ".bat" or ".cmd"
                or ".rb" or ".pl" or ".go" or ".rs" => 1,
            _ => 2
        };

    private static SkillNote Describe(string name, string change, string[] paths, IEnumerable<PageRow> rows) =>
        new(name, change, paths.Length, [.. paths.OrderBy(Priority).Take(10)], Excerpts(rows, "Added"), Excerpts(rows, "Removed"));

    public static PatchNotes FromLinked(string path, LinkedFile[] files, string[] outside)
    {
        var rows = files.FirstOrDefault(file => file.Path == "SKILL.md")?.Patch is { } patch
            ? ReviewArtifact.Rows(patch) : [];
        var name = Path.GetFileName(Path.GetDirectoryName(path)) ?? path;
        return new([Describe(name, "Changed", [.. files.Select(file => file.Path)], rows)], [], 0, outside.Length, false);
    }

    public static PatchNotes FromCheckout(Checkout repo, ReviewArtifact artifact)
    {
        var files = repo.Files ?? [];
        var folders = new Dictionary<string, SkillImpact>();
        foreach (var skill in repo.Impact?.Skills ?? [])
        {
            folders[skill.Folder] = skill;
            if (skill.Change is "Moved" or "ProbableMove" && skill.Matches is [var destination])
                folders[destination] = skill;
        }

        string Owner(string path)
        {
            while (path.LastIndexOf('/') is var slash && slash >= 0)
            {
                path = path[..slash];
                if (folders.ContainsKey(path)) return path;
            }
            return folders.ContainsKey(".") ? "." : "";
        }

        var groups = files.Index().GroupBy(item => folders.GetValueOrDefault(Owner(item.Item.Path)));
        List<SkillNote> notes = [];
        foreach (var group in groups)
        {
            var skill = group.Key;
            var permissionsChanged = skill?.Fields.Any(field => field.Name is "allowed-tools" or "disallowed-tools");
            if (skill is { Change: "Moved" or "ProbableMove", Matches: [var destination] })
            {
                notes.Add(new(skill.Name, skill.Change, skill.Files, [], [], [], permissionsChanged,
                    $"{skill.Folder} → {destination}"));
                continue;
            }
            var rows = group.Where(item => item.Item.Kind == ContentKind.Text &&
                Path.GetFileName(item.Item.Path) == "SKILL.md" && skill?.Change is "Added" or "Changed")
                .SelectMany(item => artifact.FileRows(item.Index));
            notes.Add(Describe(skill?.Name ?? "Repository files", skill?.Change ?? "Changed",
                [.. group.Select(item => item.Item.Path)], rows) with { PermissionsChanged = permissionsChanged });
        }
        return new([.. notes], [.. (repo.Log ?? []).Where(line => line.Length <= 240).Take(6)],
            repo.Flags.Length, 0, repo.Impact is null or { Partial: true } || repo.CompleteEvidence != true);
    }
}
