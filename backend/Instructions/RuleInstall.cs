using System.Security.Cryptography;
using System.Text;

namespace Taxis;

internal sealed record RuleChange(string Agent, string Path, string Before, string After, string From, string To,
    bool OverridePresent);
internal sealed record RulePreview(Guid Approval, string SourcePath, string SourceHash, RuleChange[] Targets);

internal static class RuleInstall
{
    private static readonly UTF8Encoding Utf8 = new(false, true);

    public static async Task<RulePreview> PreviewAsync(LocalInventory inventory, Workspace workspace,
        CancellationToken cancellation)
    {
        var sources = inventory.Suggestions.Where(item => item.Kind is SourceKind.Core or SourceKind.Global).ToArray();
        if (sources.Any(item => !workspace.Sources.Any(row => row.Source == item)))
            throw new ArgumentException("Track core.md and both global instruction files before installing.");
        var configured = Environment.GetEnvironmentVariable("CODEX_HOME");
        if (!string.IsNullOrWhiteSpace(configured) &&
            !Path.GetFullPath(Path.Combine(configured, "AGENTS.md")).Equals(
                sources.Single(item => item.Agent == "Codex").Path, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("CODEX_HOME differs from the tracked Codex destination. Installation blocked.");

        var core = sources.Single(item => item.Kind == SourceKind.Core);
        var content = await ReadAsync(core.Path, cancellation);
        var rules = Decode(content).Trim();
        if (rules.Length == 0 || rules.Contains(LocalInventory.Begin) || rules.Contains(LocalInventory.End))
            throw new ArgumentException("The source must contain rules without managed markers.");
        List<RuleChange> changes = [];
        foreach (var target in sources.Where(item => item.Kind == SourceKind.Global))
        {
            var bytes = await ReadAsync(target.Path, cancellation);
            var (before, after, updated) = Replace(bytes, rules);
            changes.Add(new(target.Agent, target.Path, before, after, Hash(bytes), Hash(updated),
                target.Agent == "Codex" && File.Exists(Path.ChangeExtension(target.Path, "override.md"))));
        }
        return new(Guid.NewGuid(), core.Path, Hash(content), [.. changes]);
    }

    public static async Task<Activity[]> InstallAsync(LocalInventory inventory, Workspace workspace, RulePreview approved)
    {
        var current = await PreviewAsync(inventory, workspace, CancellationToken.None);
        if (current.SourceHash != approved.SourceHash || !current.Targets.SequenceEqual(approved.Targets))
            throw new ArgumentException("The source or a target changed. Review a new preview.");

        List<Activity> results = [];
        foreach (var target in approved.Targets)
        {
            var outcome = "Installation failed · verify this file";
            try
            {
                var source = await ReadAsync(approved.SourcePath, CancellationToken.None);
                if (Hash(source) != approved.SourceHash)
                    throw new ArgumentException("Source changed.");
                await WriteAsync(target, Decode(source).Trim());
                var actual = await ReadAsync(target.Path, CancellationToken.None);
                if (Hash(actual) == target.To)
                    outcome = target.From == target.To ? "Rules already current" : "Rules installed and verified";
            }
            catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException)
            {
                outcome = "Installation failed · check permissions and file revisions";
            }
            results.Add(new(DateTimeOffset.UtcNow, outcome, target.Path,
                outcome.StartsWith("Installation failed", StringComparison.Ordinal)
                    ? $"Before {target.From} · expected {target.To}" : $"{target.From} → {target.To}"));
        }
        return [.. results];
    }

    private static async Task WriteAsync(RuleChange target, string rules)
    {
        var original = await ReadAsync(target.Path, CancellationToken.None);
        if (Hash(original) != target.From)
            throw new ArgumentException("Target changed.");
        if (target.From == target.To)
            return;
        var updated = Replace(original, rules).Updated;
        if (Hash(updated) != target.To)
            throw new ArgumentException("The replacement differs from the preview.");
        var temporary = $"{target.Path}.{Guid.NewGuid():N}.tmp";
        try
        {
            await File.WriteAllBytesAsync(temporary, updated);
            if (Hash(await ReadAsync(target.Path, CancellationToken.None)) != target.From)
                throw new ArgumentException("Target changed.");
            File.Replace(temporary, target.Path, null);
        }
        finally
        {
            File.Delete(temporary);
        }
    }

    private static (string Before, string After, byte[] Updated) Replace(byte[] original, string rules)
    {
        var text = Decode(original);
        var begin = text.IndexOf(LocalInventory.Begin, StringComparison.Ordinal);
        var end = text.IndexOf(LocalInventory.End, StringComparison.Ordinal);
        if (begin < 0 || end < begin + LocalInventory.Begin.Length ||
            begin != text.LastIndexOf(LocalInventory.Begin, StringComparison.Ordinal) ||
            end != text.LastIndexOf(LocalInventory.End, StringComparison.Ordinal))
            throw new ArgumentException("Both destinations must have exactly one ordered pair of managed markers.");

        var start = begin + LocalInventory.Begin.Length;
        var before = text[start..end];
        var after = "\n" + rules + "\n";
        var updated = Utf8.GetBytes(text[..start] + after + text[end..]);
        if (original.AsSpan().StartsWith(Encoding.UTF8.Preamble))
            updated = [.. Encoding.UTF8.Preamble, .. updated];
        return (before, after, updated);
    }

    private static async Task<byte[]> ReadAsync(string path, CancellationToken cancellation)
    {
        LocalInventory.CheckDirectory(Path.GetDirectoryName(path) ?? throw new IOException());
        LocalInventory.RejectLink(File.GetAttributes(path));
        return await File.ReadAllBytesAsync(path, cancellation);
    }

    private static string Decode(byte[] bytes) =>
        Utf8.GetString(bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble) ? bytes.AsSpan(3) : bytes);

    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));
}
