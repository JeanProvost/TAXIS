using System.Text;
using System.Text.RegularExpressions;

namespace Taxis;

internal sealed record ProjectRequest(string Project, string Directory);
internal sealed record LessonReview(ProjectRequest Scope, string Hash);
internal sealed record Lesson(string Path, int Line, string Text, string Hash);
internal sealed record InstructionLayer(string Directory, bool Agents, bool Override, bool Claude,
    int? ImportLine, bool Commands, bool DuplicatedRules);
internal sealed record ProjectInspection(InstructionLayer[] Layers, Lesson[] Lessons)
{
    public static async Task<ProjectInspection> ReadAsync(Workspace workspace, ProjectRequest request,
        CancellationToken cancellation)
    {
        var project = workspace.Sources.FirstOrDefault(item => item.Source.Kind == SourceKind.Project &&
            item.Source.Path == request.Project)?.Source ?? throw new ArgumentException("Choose a tracked project.");
        var parts = (request.Directory ?? "").Split(['/', '\\'], StringSplitOptions.RemoveEmptyEntries);
        if (Path.IsPathRooted(request.Directory) || parts.Any(part => part == ".." || part != "." &&
            (part.EndsWith('.') || part.EndsWith(' ') || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)))
            throw new ArgumentException("Use a relative directory inside the selected project.");

        List<InstructionLayer> layers = [];
        List<Lesson> lessons = [];
        try
        {
            var core = workspace.Sources.FirstOrDefault(row => row.Source.Kind == SourceKind.Core && row.Issue is null);
            var rules = core is null ? null : await ReadTextAsync(core.Source.Path, cancellation);
            var folder = project.Path;
            LocalInventory.CheckDirectory(folder);
            foreach (var part in parts.Where(part => part != ".").Prepend("."))
            {
                if (part != ".")
                    folder = Path.Combine(folder, part);
                LocalInventory.RejectLink(new DirectoryInfo(folder).Attributes);
                var agents = await ReadTextAsync(Path.Combine(folder, "AGENTS.md"), cancellation);
                var claude = await ReadTextAsync(Path.Combine(folder, "CLAUDE.md"), cancellation);
                var overrides = await ReadTextAsync(Path.Combine(folder, "AGENTS.override.md"), cancellation);
                var log = Path.Combine(folder, "LESSONS.md");
                var text = await ReadTextAsync(log, cancellation);
                if (text is not null)
                    lessons.AddRange(Candidates(log, text));

                var imports = Lines(claude).FirstOrDefault(row => row.Text is "@AGENTS.md" or "@./AGENTS.md");
                var commands = Lines(agents).Any(row => row.Text.Equals("## Commands", StringComparison.OrdinalIgnoreCase));
                var duplicate = new[] { agents, overrides, claude }.Any(content => content is not null &&
                    (content.Contains(LocalInventory.Begin) || !string.IsNullOrWhiteSpace(rules) && content.Contains(rules.Trim())));
                layers.Add(new(folder, !string.IsNullOrWhiteSpace(agents), !string.IsNullOrWhiteSpace(overrides),
                    claude is not null, imports.Number == 0 ? null : imports.Number, commands, duplicate));
            }
            return new([.. layers], [.. lessons]);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or DecoderFallbackException)
        {
            throw new ArgumentException("Cannot inspect this directory. Check the path, permissions, links and UTF-8 encoding.");
        }
    }

    private static async Task<string?> ReadTextAsync(string path, CancellationToken cancellation)
    {
        try
        {
            LocalInventory.CheckDirectory(Path.GetDirectoryName(path) ?? throw new IOException());
            LocalInventory.RejectLink(File.GetAttributes(path));
            return (await File.ReadAllTextAsync(path, new UTF8Encoding(false, true), cancellation)).ReplaceLineEndings("\n");
        }
        catch (FileNotFoundException)
        {
            return null;
        }
    }

    private static IEnumerable<(int Number, string Text)> Lines(string? text)
    {
        if (text is null)
            yield break;
        string? fence = null;
        var number = 0;
        foreach (var raw in text.Split('\n'))
        {
            number++;
            var line = raw.Trim();
            if (fence is not null)
            {
                if (line.StartsWith(fence, StringComparison.Ordinal) && line.Trim(fence[0]).Length == 0)
                    fence = null;
                continue;
            }
            if (line.StartsWith("~~~") || line.StartsWith("```"))
            {
                fence = line[..(line.Length - line.TrimStart(line[0]).Length)];
                continue;
            }
            if (!raw.StartsWith("    ") && !raw.StartsWith('\t'))
                yield return (number, line);
        }
    }

    private static IEnumerable<Lesson> Candidates(string path, string text)
    {
        var raw = text.Split('\n');
        var start = 0;
        var global = false;
        foreach (var row in Lines(text).Append((Number: raw.Length + 1, Text: "## End")))
        {
            if (row.Text.StartsWith("## "))
            {
                if (start > 0 && global)
                {
                    var body = string.Join('\n', raw[(start - 1)..(row.Number - 1)]).Trim();
                    yield return new(path, start, body, LocalInventory.Hash(path + "\n" + body));
                }
                start = row.Number;
                global = false;
            }
            else if (Regex.IsMatch(row.Text.Replace("**", ""), @"^Applies to:\s*global$", RegexOptions.IgnoreCase))
                global = true;
        }
    }
}
