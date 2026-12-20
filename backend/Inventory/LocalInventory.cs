using System.Security.Cryptography;
using System.Text;

namespace Taxis;

internal enum SourceKind { Skills, Project, Instruction, Global, Core }
internal sealed record Source(string Path, string Agent, SourceKind Kind);
internal sealed record Observation(string Path, string? Hash, string? BlockHash = null,
    string? PersonalHash = null, bool InvalidMarkers = false, bool OverridePresent = false);
internal sealed record FileObservation(Observation Seen, byte[]? Content = null);
internal sealed record SkippedLink(string Path, string? Target);
internal sealed record InventoryResult(List<FileObservation> Items, List<SkippedLink> SkippedLinks);

internal sealed class LocalInventory(string home, string? fixture)
{
    internal const string Begin = "<!-- BEGIN agent-rules core: managed by install.ps1, edit core.md instead -->";
    internal const string End = "<!-- END agent-rules core -->";
    internal const int ReviewByteLimit = 128 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);

    public Source[] Suggestions => [
        new(Path.Combine(home, ".codex", "skills"), "Codex", SourceKind.Skills),
        new(Path.Combine(home, ".agents", "skills"), "Shared", SourceKind.Skills),
        new(Path.Combine(home, ".claude", "skills"), "Claude Code", SourceKind.Skills),
        new(Path.Combine(home, ".claude", "plugins"), "Claude plugins", SourceKind.Skills),
        new(Path.Combine(home, ".codex", "plugins", "cache"), "Codex cache", SourceKind.Skills),
        .. HermesSources(),
        new(Path.Combine(home, "agent-rules", "core.md"), "Shared rules", SourceKind.Core),
        new(Path.Combine(home, ".codex", "AGENTS.md"), "Codex", SourceKind.Global),
        new(Path.Combine(home, ".claude", "CLAUDE.md"), "Claude Code", SourceKind.Global)
    ];

    private IEnumerable<Source> HermesSources()
    {
        var local = Path.Combine(home, "AppData", "Local");
        var configured = Environment.GetEnvironmentVariable("HERMES_HOME");
        if (home.Equals(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), StringComparison.OrdinalIgnoreCase))
            local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        HashSet<string> seen = new(StringComparer.OrdinalIgnoreCase);
        foreach (var path in new[] { Path.Combine(local, "hermes"), Path.Combine(home, ".hermes"), configured })
        {
            if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) || path.StartsWith(@"\\"))
                continue;
            var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            if (!root.StartsWith(home + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                continue;
            var profiles = Path.Combine(root, "profiles");
            string[] children = [];
            try
            {
                CheckDirectory(root);
                if (Directory.Exists(profiles))
                {
                    CheckDirectory(profiles);
                    children = Directory.GetDirectories(profiles);
                }
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                if (!Directory.Exists(root)) continue;
            }
            foreach (var folder in children.Prepend(root))
            {
                if (!seen.Add(folder)) continue;
                try { CheckDirectory(folder); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException) { continue; }
                var label = folder == root ? "Hermes Default" : $"Hermes {Path.GetFileName(folder)}";
                var skills = Path.Combine(folder, "skills");
                var soul = Path.Combine(folder, "SOUL.md");
                if (Directory.Exists(skills)) yield return new(skills, label, SourceKind.Skills);
                if (File.Exists(soul)) yield return new(soul, label, SourceKind.Instruction);
            }
        }
    }

    public bool OptionalLegacy(Source source) =>
        source.Agent == "Hermes" && (source.Path.Equals(Path.Combine(home, ".hermes", "skills"), StringComparison.OrdinalIgnoreCase)
            || source.Path.Equals(Path.Combine(home, ".hermes", "SOUL.md"), StringComparison.OrdinalIgnoreCase));

    public SkillInventory Classify(Source source) => new(home, source);

    public SourceResolver Resolve(Source source) => new(home, fixture, source);
    public string? Checkout(string path) => SkillInventory.Repository(home, path);

    public bool ManagedMarkdown(Workspace workspace, string path)
    {
        var relative = Path.GetRelativePath(home, path);
        var parts = relative.Split(Path.DirectorySeparatorChar);
        if (Path.IsPathRooted(relative) || parts.Contains("..") || parts.Any(part =>
            part.Equals(".git", StringComparison.OrdinalIgnoreCase) || part.Equals("node_modules", StringComparison.OrdinalIgnoreCase)) ||
            !path.EndsWith(".md", StringComparison.OrdinalIgnoreCase) ||
            Path.GetFileName(path).Equals("SKILL.md", StringComparison.OrdinalIgnoreCase))
            return true;

        if (Suggestions.Concat(workspace.Sources.Select(row => row.Source)).Any(source =>
            source.Kind == SourceKind.Skills && Inside(path, source.Path) ||
            source.Kind is SourceKind.Core or SourceKind.Global && path.Equals(source.Path, StringComparison.OrdinalIgnoreCase)))
            return true;

        return AgentDirectory(".codex", "CODEX_HOME") || AgentDirectory(".claude", "CLAUDE_CONFIG_DIR");

        bool AgentDirectory(string defaultFolder, string variable)
        {
            var configured = Environment.GetEnvironmentVariable(variable);
            return Protected(Path.Combine(home, defaultFolder)) ||
                configured is not null && Path.IsPathFullyQualified(configured) && Protected(Path.GetFullPath(configured));
        }

        bool Protected(string folder) => Inside(path, Path.Combine(folder, "plugins")) ||
            Inside(path, Path.Combine(folder, "skills")) ||
            path.Equals(Path.Combine(folder, "AGENTS.md"), StringComparison.OrdinalIgnoreCase) ||
            path.Equals(Path.Combine(folder, "AGENTS.override.md"), StringComparison.OrdinalIgnoreCase) ||
            path.Equals(Path.Combine(folder, "CLAUDE.md"), StringComparison.OrdinalIgnoreCase);
    }

    private static bool Inside(string path, string folder) =>
        path.StartsWith(Path.TrimEndingDirectorySeparator(folder) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);

    public Source Register(string path, SourceKind kind)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) ||
            path.StartsWith(@"\\") || path.StartsWith('/') ||
            path[2..].Contains(':'))
            throw new ArgumentException("Choose an absolute local path under your user folder.");

        var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
        if (!full.StartsWith(home + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
            full.Split(Path.DirectorySeparatorChar).Any(part => part.EndsWith('.') || part.EndsWith(' ')))
            throw new ArgumentException("Choose a path inside your user folder.");

        var suggested = Suggestions.FirstOrDefault(item => item.Path.Equals(full, StringComparison.OrdinalIgnoreCase));
        if (suggested is not null)
            return suggested;
        return kind switch
        {
            SourceKind.Instruction when full.EndsWith(".md", StringComparison.OrdinalIgnoreCase)
                => new(full, "Custom", kind),
            SourceKind.Project or SourceKind.Skills => new(full, Path.GetFileName(full), kind),
            _ => throw new ArgumentException("Select a skills folder, project folder or Markdown file.")
        };
    }

    public async Task<InventoryResult> ReadAsync(Source source, bool capture, CancellationToken cancellation)
    {
        var folder = source.Kind is SourceKind.Skills or SourceKind.Project;
        var parent = folder ? source.Path : Path.GetDirectoryName(source.Path)
            ?? throw new IOException("Missing parent.");
        CheckDirectory(parent);

        if (!folder)
            return new([await ReadFileAsync(source.Path, source.Kind, capture, true, cancellation)], []);

        List<FileObservation> results = [];
        List<SkippedLink> skipped = [];
        var files = source.Kind == SourceKind.Project
            ? Directory.EnumerateFiles(parent).Where(file => Path.GetFileName(file).ToUpperInvariant()
                is "AGENTS.MD" or "AGENT.MD" or "CLAUDE.MD" or "SOUL.MD" or "LESSONS.MD" or "AGENTS.OVERRIDE.MD")
            : SkillFiles(parent, skipped, cancellation);
        foreach (var file in files)
            results.Add(await ReadFileAsync(file, source.Kind, capture, false, cancellation));
        return new(results, skipped);
    }

    internal static async Task<FileObservation> ReadCurrentAsync(Source source, string path, bool capture,
        CancellationToken cancellation)
    {
        var parent = Path.GetDirectoryName(path) ?? throw new IOException("Missing parent.");
        if (source.Kind is SourceKind.Project or SourceKind.Skills)
        {
            CheckDirectory(source.Path);
            var relative = Path.GetRelativePath(source.Path, path);
            if (Path.IsPathRooted(relative) || relative.Split(Path.DirectorySeparatorChar).Contains(".."))
                throw new IOException("File is outside its source.");
            var folder = source.Path;
            try
            {
                foreach (var part in relative.Split(Path.DirectorySeparatorChar).SkipLast(1))
                {
                    folder = Path.Combine(folder, part);
                    RejectLink(File.GetAttributes(folder));
                }
            }
            catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
            {
                return new(new(path, null));
            }
        }
        else if (!string.Equals(path, source.Path, StringComparison.OrdinalIgnoreCase))
            throw new IOException("File is outside its source.");
        CheckDirectory(parent);
        return await ReadFileAsync(path, source.Kind, capture, true, cancellation);
    }

    private static IEnumerable<string> SkillFiles(string folder, List<SkippedLink> skipped, CancellationToken cancellation)
    {
        var pending = new Stack<string>();
        pending.Push(folder);
        while (pending.TryPop(out var current))
        {
            cancellation.ThrowIfCancellationRequested();
            foreach (var item in new DirectoryInfo(current).EnumerateFileSystemInfos())
            {
                if (item.Name == ".git")
                    continue;
                if (item.Attributes.HasFlag(FileAttributes.ReparsePoint))
                {
                    string? target = null;
                    try { target = item.LinkTarget; }
                    catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
                    skipped.Add(new(item.FullName, target));
                    continue;
                }
                if (item is DirectoryInfo)
                    pending.Push(item.FullName);
                else if (item.Name.Equals("SKILL.md", StringComparison.OrdinalIgnoreCase))
                    yield return item.FullName;
            }
        }
    }

    internal static void CheckDirectory(string path)
    {
        for (var current = new DirectoryInfo(path); current is not null; current = current.Parent)
            RejectLink(File.GetAttributes(current.FullName));
    }

    internal static void RejectLink(FileAttributes attributes)
    {
        if (attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("Linked paths are excluded.");
    }

    private static async Task<FileObservation> ReadFileAsync(string path, SourceKind kind, bool capture,
        bool allowMissing, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        try
        {
            RejectLink(File.GetAttributes(path));
        }
        catch (FileNotFoundException) when (allowMissing)
        {
            // Confirm absence independently of an inaccessible or missing parent.
            var parent = Path.GetDirectoryName(path) ?? throw new IOException();
            if (Directory.EnumerateFiles(parent).Contains(path, StringComparer.OrdinalIgnoreCase))
                throw;
            return new(new(path, null));
        }

        await using var stream = File.OpenRead(path);
        if (kind is not (SourceKind.Core or SourceKind.Global))
        {
            if (capture && stream.Length <= ReviewByteLimit)
            {
                var bytes = await ReadBoundedAsync(stream, cancellation);
                if (bytes is not null)
                    return new(new(path, Hash(bytes)), ReviewText(bytes) is null ? null : bytes);
                stream.Position = 0;
            }
            return new(new(path, Convert.ToHexString(await SHA256.HashDataAsync(stream, cancellation))));
        }

        using var reader = new StreamReader(stream, Utf8);
        var text = (await reader.ReadToEndAsync(cancellation)).ReplaceLineEndings("\n");
        if (kind == SourceKind.Core)
        {
            text = text.Trim();
            return new(new(path, Hash(text)), capture ? ReviewBytes(text) : null);
        }
        var start = text.IndexOf(Begin, StringComparison.Ordinal);
        var stop = text.IndexOf(End, StringComparison.Ordinal);
        var valid = start >= 0 && stop >= start + Begin.Length &&
            start == text.LastIndexOf(Begin, StringComparison.Ordinal) &&
            stop == text.LastIndexOf(End, StringComparison.Ordinal);
        var personal = valid ? text.Remove(start, stop + End.Length - start) : text;
        var hasOverride = Path.GetFileName(path).Equals("AGENTS.md", StringComparison.OrdinalIgnoreCase) &&
            File.Exists(Path.ChangeExtension(path, "override.md"));
        return new(new(path, Hash(text), valid ? Hash(text[(start + Begin.Length)..stop].Trim()) : null,
            Hash(personal), !valid && (start >= 0 || stop >= 0), hasOverride), capture ? ReviewBytes(text) : null);
    }

    internal static async Task<byte[]?> ReadBoundedAsync(FileStream stream, CancellationToken cancellation)
    {
        if (stream.Length > ReviewByteLimit)
            return null;
        var buffer = new byte[(int)stream.Length + 1];
        var length = await stream.ReadAtLeastAsync(buffer, buffer.Length, false, cancellation);
        return length < buffer.Length ? buffer[..length] : null;
    }

    internal static byte[]? ReviewBytes(string text)
    {
        if (text.Contains('\0') || text.AsSpan().Count('\n') >= 4096 || text.Length > ReviewByteLimit)
            return null;
        try
        {
            return Utf8.GetByteCount(text) <= ReviewByteLimit ? Utf8.GetBytes(text) : null;
        }
        catch (EncoderFallbackException)
        {
            return null;
        }
    }

    internal static string? ReviewText(byte[]? bytes)
    {
        if (bytes is null || bytes.Length > ReviewByteLimit)
            return null;
        try
        {
            var span = bytes.AsSpan();
            var text = Utf8.GetString(span.StartsWith(Encoding.UTF8.Preamble) ? span[3..] : span);
            return !text.Contains('\0') && text.AsSpan().Count('\n') < 4096 ? text : null;
        }
        catch (DecoderFallbackException)
        {
            return null;
        }
    }

    internal static string Hash(string text) => Hash(Encoding.UTF8.GetBytes(text));
    internal static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));
}
