using System.Diagnostics;
using System.Text.Json;

namespace Taxis;

internal sealed record InstallationInfo(string Kind, string? Repository = null, string? Plugin = null,
    string? Version = null, string? Evidence = null);

internal sealed class SkillInventory
{
    private readonly string home;
    private readonly Source source;
    private readonly HashSet<string> bundled = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, string> claude = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, bool> receipts = new(StringComparer.OrdinalIgnoreCase);
    private Dictionary<string, bool> configured = [];
    private bool manifestAvailable;

    public SkillInventory(string home, Source source)
    {
        this.home = home;
        this.source = source;
        try
        {
            if (source.Agent.StartsWith("Hermes ", StringComparison.Ordinal))
            {
                var manifest = Path.Combine(source.Path, ".bundled_manifest");
                LocalInventory.RejectLink(File.GetAttributes(manifest));
                foreach (var line in File.ReadLines(manifest))
                {
                    var split = line.IndexOf(':');
                    if (split > 0) bundled.Add(line[..split]);
                }
            }
            if (source.Agent == "Claude plugins")
            {
                using var document = Metadata(Path.Combine(source.Path, "installed_plugins.json"));
                if (!document.RootElement.TryGetProperty("plugins", out var plugins)) return;
                foreach (var plugin in plugins.EnumerateObject())
                    foreach (var entry in plugin.Value.EnumerateArray())
                        if (entry.TryGetProperty("installPath", out var path) && path.GetString() is string folder)
                            claude[Path.TrimEndingDirectorySeparator(folder)] = plugin.Name;
                manifestAvailable = true;
            }
        }
        catch (Exception error) when (Unavailable(error))
        {
            // Missing or malformed optional metadata cannot establish an installation.
            claude.Clear();
            bundled.Clear();
        }
    }

    public async Task ReadCodexAsync(CancellationToken cancellation)
    {
        if (source.Agent != "Codex cache") return;
        var config = Path.Combine(home, ".codex", "config.toml");
        const string readPlugins = """
            import json, sys, tomllib
            with open(sys.argv[1], 'rb') as config:
                plugins = tomllib.load(config).get('plugins', {})
            print(json.dumps({name: entry['enabled'] for name, entry in plugins.items()
                              if isinstance(entry, dict) and isinstance(entry.get('enabled'), bool)}))
            """;
        var info = new ProcessStartInfo("python")
        {
            ArgumentList = { "-I", "-B", "-c", readPlugins, config },
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        using var process = new Process { StartInfo = info };
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        limit.CancelAfter(TimeSpan.FromSeconds(5));
        try
        {
            LocalInventory.RejectLink(File.GetAttributes(config));
            process.Start();
            using var stop = limit.Token.Register(() => { if (!process.HasExited) process.Kill(); });
            var output = process.StandardOutput.ReadToEndAsync(limit.Token);
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, limit.Token);
            await Task.WhenAll(output, errors, process.WaitForExitAsync(limit.Token));
            if (process.ExitCode == 0)
                configured = JsonSerializer.Deserialize<Dictionary<string, bool>>(await output) ?? [];
        }
        catch (Exception error) when (Unavailable(error) || error is System.ComponentModel.Win32Exception ||
            error is OperationCanceledException && !cancellation.IsCancellationRequested)
        {
            // Inventory still works offline without Python or TOML support.
        }
    }

    private static bool Unavailable(Exception error) =>
        error is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException;

    private static JsonDocument Metadata(string path)
    {
        LocalInventory.RejectLink(File.GetAttributes(path));
        using var stream = File.OpenRead(path);
        return JsonDocument.Parse(stream);
    }

    private bool HasReceipt(string folder)
    {
        if (receipts.TryGetValue(folder, out var found)) return found;
        try
        {
            using var document = Metadata(Path.Combine(folder, ".codex-remote-plugin-install.json"));
            found = document.RootElement.TryGetProperty("remote_plugin_id", out var id)
                && !string.IsNullOrWhiteSpace(id.GetString());
        }
        catch (Exception error) when (Unavailable(error)) { found = false; }
        return receipts[folder] = found;
    }

    public InstallationInfo Describe(string file)
    {
        var parts = Path.GetRelativePath(source.Path, file).Split(Path.DirectorySeparatorChar);
        if (source.Agent == "Claude plugins" && parts is ["cache", var market, var name, var version, ..])
        {
            var folder = Path.Combine(source.Path, "cache", market, name, version);
            if (claude.TryGetValue(folder, out var plugin))
                return new("Marketplace managed", Plugin: plugin, Version: version, Evidence: "Claude installation record");
            return new(manifestAvailable ? "Inactive cache" : "Unverified cache", Plugin: $"{name}@{market}", Version: version);
        }
        if (source.Agent == "Codex cache" && parts is [var store, var tool, var build, ..])
        {
            var id = $"{tool}@{store}";
            if (configured.TryGetValue(id, out var enabled))
                return new(enabled ? "Configured cache" : "Inactive cache", Plugin: id, Version: build,
                    Evidence: enabled ? "Plugin enabled in Codex · active version unverified" : "Plugin disabled in Codex");
            if (HasReceipt(Path.Combine(source.Path, store, tool)))
                return new("Installed plugin cache", Plugin: id, Version: build,
                    Evidence: "Codex installation receipt · active version unverified");
            return new("Unverified cache", Plugin: id, Version: build);
        }
        if (source.Agent == "Codex" && parts[0] == ".system")
            return new("Bundled", Evidence: "Codex system skills");
        if (parts.Length > 1 && bundled.Contains(parts[^2]))
            return new("Bundled", Evidence: "Hermes bundled manifest");
        var repository = Repository(home, file);
        if (source.Agent == "Claude plugins" && parts is ["marketplaces", var marketplace, ..])
            return new("Marketplace source", repository, marketplace);
        if (repository is null) return new("Unknown origin");
        var parent = source.Path.StartsWith(repository + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        return new(parent ? "Project repository" : "Git managed", repository);
    }

    internal static string? Repository(string home, string file)
    {
        for (var folder = Path.GetDirectoryName(file); folder is not null &&
            !folder.Equals(home, StringComparison.OrdinalIgnoreCase); folder = Path.GetDirectoryName(folder))
        {
            var git = Path.Combine(folder, ".git");
            if (!Directory.Exists(git) && !File.Exists(git)) continue;
            try
            {
                var attributes = File.GetAttributes(git);
                LocalInventory.RejectLink(attributes);
                if (attributes.HasFlag(FileAttributes.Directory))
                    return File.Exists(Path.Combine(git, "HEAD")) ? folder : null;
                using var reader = File.OpenText(git);
                return reader.ReadLine()?.StartsWith("gitdir: ", StringComparison.Ordinal) == true ? folder : null;
            }
            catch (Exception error) when (Unavailable(error)) { return null; }
        }
        return null;
    }
}
