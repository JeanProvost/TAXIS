using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Taxis;

internal enum OriginState { Unknown, Candidate, Verified, Failed }

/// <summary>Verified means the content on disk matches recorded evidence, not that the copy is current.</summary>
internal sealed record Origin(OriginState State, string Method, string Evidence, string? Repository = null,
    string? RelativePath = null, string? Revision = null, string? Fingerprint = null)
{
    public bool Comparable => Method is "Skill lock" or "Manual link" && Repository is not null && RelativePath is not null;
}

internal sealed record SourceLink(string Repository, string RelativePath);

/// <summary>Success, commit, outcome and hash describe the last successful comparison. Issue describes the latest attempt.</summary>
internal sealed record Comparison(DateTimeOffset Attempt, string? Issue, DateTimeOffset? Success = null, string? Commit = null,
    string? Outcome = null, string? Hash = null, int Changed = 0, string[]? Files = null);

internal sealed partial class SourceResolver(string home, string? fixture, Source source)
{
    private sealed record Locked(string? Repository, string? Folder, string? Fingerprint);
    private sealed record Tree(string? Remote, string Revision, Dictionary<string, string> Blobs);

    private readonly Dictionary<string, Tree?> trees = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, JsonDocument?> documents = new(StringComparer.OrdinalIgnoreCase);
    private Dictionary<string, Locked>? locks;
    private Dictionary<string, string>? bundle;
    private ILookup<string, string>? agentSkills;

    public async Task<Origin> ResolveAsync(string file, InstallationInfo installation, CancellationToken cancellation)
    {
        try
        {
            if (installation.Repository is { } checkout)
                return await CheckoutAsync(checkout, file, cancellation);
            if (source.Agent == "Claude plugins")
                return await PluginAsync(file, cancellation);
            if (source.Agent == "Codex cache")
                return new(OriginState.Unknown, "Codex plugin", "Codex records no repository or revision");
            if (source.Agent is "Claude Code" or "Shared")
                return FromLock(file);
            if (source.Agent.StartsWith("Hermes ", StringComparison.Ordinal))
                return await HermesAsync(file, cancellation);
            return new(OriginState.Unknown, "None", "No origin record found");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException
            or InvalidOperationException or KeyNotFoundException)
        {
            return new(OriginState.Failed, "Unavailable", "Origin metadata could not be read");
        }
    }

    internal static string? Normalize(string? url, string? fixture)
    {
        if (url is null) return null;
        if (fixture is not null && Path.IsPathFullyQualified(url))
            return Path.GetFullPath(url).StartsWith(fixture + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ? url : null;
        var ssh = GitHubSsh().Match(url);
        if (ssh.Success) url = "https://github.com/" + ssh.Groups[1].Value;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var parsed) || parsed.Scheme != Uri.UriSchemeHttps || parsed.Host.Length == 0 ||
            parsed.UserInfo.Length > 0 || url.AsSpan().IndexOfAny("?#\\@") >= 0 || url.Any(c => char.IsWhiteSpace(c) || char.IsControl(c)))
            return null;
        url = url.TrimEnd('/');
        return parsed.Host == "github.com" && url.EndsWith(".git", StringComparison.Ordinal) ? url[..^4] : url;
    }

    internal static string? RelativeFolder(string? path)
    {
        path = path?.Trim().TrimEnd('/');
        if (path is null || path.AsSpan().IndexOfAny("\\:") >= 0 || path.Any(char.IsControl)) return null;
        if (path.StartsWith("./", StringComparison.Ordinal)) path = path[2..];
        if (path is "" or ".") return ".";
        return path.Split('/').Any(part => part is "" or "." or "..") ? null : path;
    }

    private static string Join(string folder, string path) => folder == "." ? path : folder + "/" + path;

    private static string Parent(string path) => path.LastIndexOf('/') is var index and > 0 ? path[..index] : ".";

    private static string Folder(string file) => Path.GetDirectoryName(file) ?? throw new IOException("Missing parent.");

    private JsonDocument? Document(string path)
    {
        if (documents.TryGetValue(path, out var known)) return known;
        try
        {
            LocalInventory.RejectLink(File.GetAttributes(path));
            using var stream = File.OpenRead(path);
            return documents[path] = JsonDocument.Parse(stream);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return documents[path] = null;
        }
    }

    private static string? Text(JsonElement item, string name) =>
        item.ValueKind == JsonValueKind.Object && item.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() : null;

    private string? Remote(JsonElement item) => Text(item, "repo") is { } repo
        ? GitHubName().IsMatch(repo) ? "https://github.com/" + repo : null
        : Normalize(Text(item, "url"), fixture);

    private Origin FromLock(string file)
    {
        var none = new Origin(OriginState.Unknown, "None", "No origin record found");
        var parts = Path.GetRelativePath(source.Path, file).Split(Path.DirectorySeparatorChar);
        if (locks is null)
        {
            var document = Document(Path.Combine(home, ".agents", ".skill-lock.json"));
            locks = document?.RootElement.GetProperty("skills").EnumerateObject().ToDictionary(item => item.Name, item =>
            {
                var name = Text(item.Value, "source");
                var repository = Text(item.Value, "sourceType") != "github" ? Normalize(Text(item.Value, "sourceUrl"), fixture)
                    : name is not null && GitHubName().IsMatch(name) ? "https://github.com/" + name : null;
                return new Locked(repository, RelativeFolder(Text(item.Value, "skillPath")) is { } path ? Parent(path) : null,
                    Text(item.Value, "skillFolderHash"));
            }, StringComparer.OrdinalIgnoreCase) ?? [];
        }
        if (parts is not [var skill, _] || !locks.TryGetValue(skill, out var entry)) return none;
        var origin = new Origin(OriginState.Candidate, "Skill lock", "", entry.Repository, entry.Folder, Fingerprint: entry.Fingerprint);
        if (entry.Repository is null || entry.Folder is null)
            return origin with { Evidence = "The lock record has no supported repository and path" };
        if (entry.Fingerprint is null)
            return origin with { Evidence = "The lock record has no folder hash" };
        return TreeHashes(Folder(file)).Contains(entry.Fingerprint)
            ? origin with { State = OriginState.Verified, Evidence = "Folder matches the hash recorded at install" }
            // Git hashes include executable and symbolic link modes, which Windows copies do not keep.
            : origin with { Evidence = "Folder hash differs from the lock record. Local edits or file modes lost on Windows can cause this." };
    }

    private async Task<Origin> HermesAsync(string file, CancellationToken cancellation)
    {
        if (bundle is null)
        {
            var manifest = Path.Combine(source.Path, ".bundled_manifest");
            bundle = new(StringComparer.OrdinalIgnoreCase);
            if (File.Exists(manifest))
            {
                LocalInventory.RejectLink(File.GetAttributes(manifest));
                foreach (var line in File.ReadLines(manifest))
                    if (line.Split(':', 2) is [{ Length: > 0 } name, var hash]) bundle[name] = hash.Trim();
            }
        }
        var folder = Folder(file);
        var fingerprint = BundleHash(folder);
        var bundled = bundle.TryGetValue(Path.GetFileName(folder), out var recorded);
        var copy = await AgentCopyAsync(file, fingerprint, cancellation);
        if (bundled && recorded == fingerprint)
            return new(OriginState.Verified, "Hermes bundle", "Folder matches the bundled fingerprint. The manifest records no revision.",
                copy?.Repository, copy?.RelativePath, Fingerprint: fingerprint);
        if (bundled)
            return new(OriginState.Candidate, "Hermes bundle", "Name is bundled, but the folder differs from the recorded fingerprint",
                Fingerprint: recorded);
        return copy is null ? new(OriginState.Unknown, "None", "No origin record found") : copy with
        {
            State = OriginState.Candidate,
            Method = "Matching content",
            Evidence = "Folder is identical to the local hermes-agent checkout. No installation record confirms it."
        };
    }

    private async Task<Origin?> AgentCopyAsync(string file, string fingerprint, CancellationToken cancellation)
    {
        var root = Folder(source.Path);
        if (Path.GetFileName(Folder(root)).Equals("profiles", StringComparison.OrdinalIgnoreCase)) root = Folder(Folder(root));
        var agent = Path.Combine(root, "hermes-agent");
        agentSkills ??= new[] { "skills", "optional-skills" }.Select(name => Path.Combine(agent, name)).Where(Directory.Exists)
            .SelectMany(path => Directory.EnumerateFiles(path, "SKILL.md", new EnumerationOptions
            {
                RecurseSubdirectories = true,
                AttributesToSkip = FileAttributes.ReparsePoint
            })).ToLookup(path => Path.GetFileName(Folder(path)), StringComparer.OrdinalIgnoreCase);
        var match = agentSkills[Path.GetFileName(Folder(file))].FirstOrDefault(path => BundleHash(Folder(path)) == fingerprint);
        return match is not null && Directory.Exists(Path.Combine(agent, ".git")) ? await CheckoutAsync(agent, match, cancellation) : null;
    }

    private async Task<Origin> CheckoutAsync(string checkout, string file, CancellationToken cancellation)
    {
        var tree = await ReadTreeAsync(checkout, "HEAD", cancellation);
        if (tree is null) return new(OriginState.Failed, "Git checkout", "Git metadata unavailable");
        var path = Path.GetRelativePath(checkout, file).Replace('\\', '/');
        if (!tree.Blobs.TryGetValue(path, out var blob))
            return new(OriginState.Unknown, "Git checkout", "The surrounding checkout does not track this file");
        var origin = new Origin(OriginState.Candidate, "Git checkout", "", tree.Remote, Parent(path), tree.Revision);
        if (tree.Remote is null) return origin with { Evidence = "The checkout has no supported credential-free remote" };
        return Blobs(file).Contains(blob) ? origin with { State = OriginState.Verified, Evidence = "SKILL.md matches the checked-out commit" }
            : origin with { Evidence = "SKILL.md differs from the checked-out commit" };
    }

    private async Task<Origin> PluginAsync(string file, CancellationToken cancellation)
    {
        var parts = Path.GetRelativePath(source.Path, file).Split(Path.DirectorySeparatorChar);
        var known = Document(Path.Combine(source.Path, "known_marketplaces.json"))?.RootElement;
        string? Marketplace(string name) => known is { } list && list.TryGetProperty(name, out var entry) &&
            entry.TryGetProperty("source", out var remote) ? Remote(remote) : null;
        if (parts is ["marketplaces", var snapshot, ..])
            return new(Marketplace(snapshot) is null ? OriginState.Unknown : OriginState.Candidate, "Marketplace snapshot",
                "Downloaded without Git history. Contents not checked.", Marketplace(snapshot), Parent(string.Join('/', parts[2..])));
        if (parts is not ["cache", var market, var name, var version, .. var rest])
            return new(OriginState.Unknown, "None", "No origin record found");

        var folder = Path.Combine(source.Path, "cache", market, name, version);
        var installed = Document(Path.Combine(source.Path, "installed_plugins.json"))?.RootElement.GetProperty("plugins")
            .EnumerateObject().Where(item => item.Name == $"{name}@{market}").SelectMany(item => item.Value.EnumerateArray())
            .Where(item => Text(item, "installPath") is { } path &&
                Path.TrimEndingDirectorySeparator(path).Equals(folder, StringComparison.OrdinalIgnoreCase)).ToArray() ?? [];
        if (installed.Length == 0) return new(OriginState.Unknown, "Claude plugin", "No installation record for this cached version");

        var checkout = Path.Combine(source.Path, "marketplaces", market);
        var listing = Document(Path.Combine(checkout, ".claude-plugin", "marketplace.json"))?.RootElement.GetProperty("plugins")
            .EnumerateArray().Where(item => Text(item, "name") == name).ToArray() ?? [];
        var origin = new Origin(OriginState.Candidate, "Claude plugin", "");
        var local = false;
        if (listing is [var plugin] && plugin.TryGetProperty("source", out var location))
        {
            local = location.ValueKind == JsonValueKind.String;
            var prefix = RelativeFolder(local ? location.GetString() : Text(location, "path") ?? ".");
            origin = origin with
            {
                Repository = local ? Marketplace(market) : Remote(location),
                RelativePath = prefix is null ? null : Parent(Join(prefix, string.Join('/', rest)))
            };
        }
        var commits = installed.Select(item => Text(item, "gitCommitSha")).Distinct().ToArray();
        if (commits.Length > 1) return origin with { Evidence = "Installation records disagree about the commit" };
        if (commits is not [{ } commit] || !Commit().IsMatch(commit))
            return origin with { Evidence = "Installation recorded without a commit" };
        origin = origin with { Revision = commit };
        if (origin.Repository is null || origin.RelativePath is null)
            return origin with { Evidence = "Commit recorded, but the marketplace listing has no supported repository and path" };
        var tree = local && Directory.Exists(Path.Combine(checkout, ".git")) ? await ReadTreeAsync(checkout, commit, cancellation) : null;
        if (tree is null) return origin with { Evidence = "Commit recorded at install. Its contents are not available locally to check." };
        return tree.Blobs.TryGetValue(Join(origin.RelativePath, rest[^1]), out var blob) && Blobs(file).Contains(blob)
            ? origin with { State = OriginState.Verified, Evidence = "SKILL.md matches the commit recorded at install" }
            : origin with { Evidence = "SKILL.md differs from the commit recorded at install" };
    }

    private async Task<Tree?> ReadTreeAsync(string checkout, string revision, CancellationToken cancellation)
    {
        var key = checkout + "\n" + revision;
        if (trees.TryGetValue(key, out var known)) return known;
        var commit = (await GitAsync(checkout, cancellation, "rev-parse", "--verify", "--quiet", revision + "^{commit}"))?.Trim();
        var listing = commit is null ? null : await GitAsync(checkout, cancellation, "ls-tree", "-r", "-z", "--full-tree", commit);
        if (commit is null || listing is null) return trees[key] = null;
        var remote = (await GitAsync(checkout, cancellation, "config", "--local", "--no-includes", "--get", "remote.origin.url"))?.Trim();
        var blobs = listing.Split('\0', StringSplitOptions.RemoveEmptyEntries).Select(line => line.Split('\t', 2))
            .ToDictionary(line => line[1], line => line[0].Split(' ')[2]);
        return trees[key] = new(Normalize(remote, fixture), commit, blobs);
    }

    internal static async Task<string?> ReadReviewedAsync(string checkout, string file, SourceKind kind, string hash,
        CancellationToken cancellation)
    {
        try
        {
            LocalInventory.CheckDirectory(checkout);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return null;
        }
        var relative = Path.GetRelativePath(checkout, file).Replace('\\', '/');
        var blob = (await GitAsync(checkout, cancellation, "rev-parse", "--verify", "--quiet", "HEAD:" + relative))?.Trim();
        if (blob is not { Length: 40 or 64 } || !blob.All(Uri.IsHexDigit))
            return null;
        var size = await GitAsync(checkout, cancellation, "cat-file", "-s", blob);
        if (!int.TryParse(size, out var length) || length > LocalInventory.ReviewByteLimit)
            return null;
        var text = await GitAsync(checkout, cancellation, "cat-file", "blob", blob);
        if (text is null)
            return null;
        if (kind is SourceKind.Core or SourceKind.Global)
            text = text.ReplaceLineEndings("\n");
        if (kind == SourceKind.Core)
            text = text.Trim();
        // Git for Windows checks out LF blobs as CRLF, so the reviewed disk bytes may use either form.
        foreach (var candidate in new[] { text, text.Replace("\r\n", "\n").Replace("\n", "\r\n") })
        {
            var bytes = LocalInventory.ReviewBytes(candidate);
            if (bytes is not null && (LocalInventory.Hash(bytes) == hash ||
                LocalInventory.Hash([.. Encoding.UTF8.Preamble, .. bytes]) == hash))
                return candidate;
        }
        return null;
    }

    private static async Task<string?> GitAsync(string folder, CancellationToken cancellation, params string[] arguments)
    {
        var info = new ProcessStartInfo("git")
        {
            WorkingDirectory = folder,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8
        };
        foreach (var name in info.Environment.Keys.Where(name => name.StartsWith("GIT_", StringComparison.OrdinalIgnoreCase)).ToArray())
            info.Environment.Remove(name);
        // Local scans stay offline even when a partial clone lacks an object.
        info.Environment["GIT_NO_LAZY_FETCH"] = "1";
        info.Environment["GIT_OPTIONAL_LOCKS"] = "0";
        info.Environment["GIT_TERMINAL_PROMPT"] = "0";
        foreach (var argument in arguments) info.ArgumentList.Add(argument);
        using var process = new Process { StartInfo = info };
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        limit.CancelAfter(TimeSpan.FromSeconds(10));
        try
        {
            process.Start();
            using var stop = limit.Token.Register(() => { if (!process.HasExited) process.Kill(entireProcessTree: true); });
            var output = process.StandardOutput.ReadToEndAsync(limit.Token);
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, limit.Token);
            await Task.WhenAll(output, errors, process.WaitForExitAsync(limit.Token));
            return process.ExitCode == 0 ? await output : null;
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception ||
            error is OperationCanceledException && !cancellation.IsCancellationRequested)
        {
            return null;
        }
    }

    private static byte[] GitObject(string kind, byte[] body) =>
        SHA1.HashData([.. Encoding.ASCII.GetBytes($"{kind} {body.Length}\0"), .. body]);

    private static byte[] Unix(byte[] content) =>
        [.. content.Where((value, index) => value != '\r' || index + 1 == content.Length || content[index + 1] != '\n')];

    // Windows checkouts can convert line endings, so both forms are acceptable evidence.
    private static string[] Blobs(string file)
    {
        var content = File.ReadAllBytes(file);
        return [Convert.ToHexStringLower(GitObject("blob", content)), Convert.ToHexStringLower(GitObject("blob", Unix(content)))];
    }

    private static string[] TreeHashes(string folder) =>
        [Convert.ToHexStringLower(TreeHash(folder, false)), Convert.ToHexStringLower(TreeHash(folder, true))];

    private static byte[] TreeHash(string folder, bool unix)
    {
        SortedList<string, byte[]> entries = new(StringComparer.Ordinal);
        foreach (var item in new DirectoryInfo(folder).EnumerateFileSystemInfos())
        {
            LocalInventory.RejectLink(item.Attributes);
            var directory = item is DirectoryInfo;
            var content = directory ? [] : File.ReadAllBytes(item.FullName);
            var hash = directory ? TreeHash(item.FullName, unix) : GitObject("blob", unix ? Unix(content) : content);
            // Git sorts a folder as if its name ended with a slash.
            entries.Add(directory ? item.Name + "/" : item.Name,
                [.. Encoding.UTF8.GetBytes($"{(directory ? "40000" : "100644")} {item.Name}\0"), .. hash]);
        }
        return GitObject("tree", [.. entries.Values.SelectMany(entry => entry)]);
    }

    // Matches _dir_hash in Hermes tools/skills_sync.py, including Python's case-insensitive path order on Windows.
    private static string BundleHash(string folder)
    {
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.MD5);
        foreach (var path in Directory.EnumerateFiles(folder, "*", new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = 0 })
            .Select(path => Path.GetRelativePath(folder, path))
            .OrderBy(path => path.ToLowerInvariant().Replace('\\', '\0'), StringComparer.Ordinal))
        {
            var file = Path.Combine(folder, path);
            LocalInventory.RejectLink(File.GetAttributes(file));
            digest.AppendData(Encoding.UTF8.GetBytes(path));
            digest.AppendData(File.ReadAllBytes(file));
        }
        return Convert.ToHexStringLower(digest.GetHashAndReset());
    }

    [GeneratedRegex(@"^git@github\.com:([\w.-]+/[\w.-]+)$")]
    private static partial Regex GitHubSsh();

    [GeneratedRegex(@"^[\w.-]+/[\w.-]+$")]
    private static partial Regex GitHubName();

    [GeneratedRegex("^([0-9a-f]{40}|[0-9a-f]{64})$")]
    private static partial Regex Commit();
}
