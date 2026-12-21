using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Taxis;

internal enum ContentKind { Text, Binary, Encoding, Submodule }
internal sealed record ReviewFile(string Path, string Status, ContentKind Kind, string OldMode, string NewMode,
    string? Text = null, int Pages = 0);
internal sealed record PageRow(string Text, int? Line, string Change, bool Continued);
internal sealed record PageRequest(Guid Artifact, int File, int Page = 0, int? Line = null);
internal sealed record ReviewPage(string Base, string Target, string Digest, int Page, int Pages, PageRow[] Rows);

/// <summary>The whole diff between two exact commits, held in memory until its approval expires.</summary>
internal sealed partial class ReviewArtifact
{
    private const int PageRows = 400;
    private const int PageCharacters = 100_000;
    private const int RowCharacters = 10_000;

    private readonly string from;
    private readonly string to;
    private readonly string digest;
    private readonly PageRow[][][] files;

    private ReviewArtifact(string from, string to, string digest, PageRow[][][] files) =>
        (this.from, this.to, this.digest, this.files) = (from, to, digest, files);

    /// <summary>Returns the checkout without file contents, plus the pages that hold them.</summary>
    public static (Checkout Summary, ReviewArtifact? Artifact) Build(Checkout repo)
    {
        if (repo.Files is null) return (repo, null);
        if (repo.Base is null || repo.UpstreamSha is null || repo.Digest is null || repo.Files.Any(file => file.Text is null) ||
            repo.Files.All(file => file.Kind != ContentKind.Encoding) && Digest(repo.Files) != repo.Digest)
            return (repo with { Files = null, Impact = null, Groups = null, Evidence = null, Blocked = "The complete review could not be verified. Fetch again." }, null);
        var pages = repo.Files.Select(file => Paginate(file.Text ?? "")).ToArray();
        var summary = repo.Files.Select((file, index) => file with { Text = null, Pages = pages[index].Length }).ToArray();
        return (repo with { Files = summary, Artifact = Guid.NewGuid() }, new(repo.Base, repo.UpstreamSha, repo.Digest, pages));
    }

    public ReviewPage Read(PageRequest request)
    {
        if (request.File < 0 || request.File >= files.Length)
            throw new ArgumentException("This file is not part of the review.");
        var pages = files[request.File];
        var page = request.Line is { } line ? Array.FindIndex(pages, rows => rows.Any(row => row.Line == line)) : request.Page;
        if (page < 0 || page >= pages.Length)
            throw new ArgumentException("This page is not part of the review.");
        return new(from, to, digest, page, pages.Length, pages[page]);
    }

    private static string Digest(ReviewFile[] files)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var file in files) hash.AppendData(Encoding.UTF8.GetBytes(file.Text ?? ""));
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    private static PageRow[][] Paginate(string text)
    {
        List<PageRow[]> pages = [];
        List<PageRow> current = [];
        var characters = 0;
        foreach (var row in Rows(text))
        {
            if (current.Count == PageRows || current.Count > 0 && characters + row.Text.Length > PageCharacters)
            {
                pages.Add([.. current]);
                current.Clear();
                characters = 0;
            }
            current.Add(row);
            characters += row.Text.Length;
        }
        pages.Add([.. current]);
        return [.. pages];
    }

    internal IEnumerable<PageRow> FileRows(int index) => files[index].SelectMany(page => page);

    internal static IEnumerable<PageRow> Rows(string text)
    {
        int? next = null;
        foreach (var line in (text.EndsWith('\n') ? text[..^1] : text).Split('\n'))
        {
            int? number = null;
            var change = "";
            // Hunk content always carries a prefix, so unprefixed lines are Git's own headers.
            if (line.StartsWith("diff --git ", StringComparison.Ordinal)) next = null;
            else if (Hunk().Match(line) is { Success: true } hunk) next = int.Parse(hunk.Groups[1].ValueSpan);
            else if (next is not null && line is [var prefix and ('+' or '-' or ' '), ..])
            {
                change = prefix switch { '+' => "Added", '-' => "Removed", _ => "" };
                if (prefix != '-') number = next++;
            }
            var start = 0;
            do
            {
                var length = Math.Min(RowCharacters, line.Length - start);
                if (start + length < line.Length && char.IsHighSurrogate(line[start + length - 1])) length--;
                yield return new(line.Substring(start, length), number, change, start > 0);
                start += length;
            } while (start < line.Length);
        }
    }

    [GeneratedRegex(@"^@@ -\d+(?:,\d+)? \+(\d+)")]
    private static partial Regex Hunk();
}

internal sealed partial class WorkspaceService
{
    private readonly Dictionary<Guid, ReviewArtifact> artifacts = [];

    private ScannerReport KeepArtifacts(ScannerReport report) => report with
    {
        Repos = [.. report.Repos.Select(repo =>
        {
            var (summary, artifact) = ReviewArtifact.Build(repo);
            if (artifact is not null && summary.Artifact is { } id) artifacts.Add(id, artifact);
            return summary;
        })]
    };

    public async Task<ReviewPage> ReadArtifactAsync(PageRequest request, CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            return artifacts.TryGetValue(request.Artifact, out var artifact) ? artifact.Read(request)
                : throw new ArgumentException("This review has expired. Fetch the repository again.");
        }
        finally
        {
            gate.Release();
        }
    }
}
