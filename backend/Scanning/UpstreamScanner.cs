using System.Diagnostics;
using System.Text.Json;

namespace Taxis;

internal sealed record Selection(string Path, string Remote);
internal sealed record CompareTarget(string Path, string? Hash, string Repository, string Folder);
internal sealed record CompareResult(string Path, string? Commit = null, string? Tree = null, string[]? Files = null,
    int Changed = 0, string? Error = null);
internal sealed record UpstreamResult(DateTimeOffset Time, Review[] Reviews, string[] Errors, Activity[] History);

internal sealed class UpstreamScanner(string script, string? fixture)
{
    public string? Accept(string? url) => SourceResolver.Normalize(url, fixture);

    public Task<CompareResult[]> CompareAsync(IEnumerable<CompareTarget> compare, CancellationToken cancellation) =>
        ExecuteAsync(new { compare, fixture }, ScannerReport.Read<CompareResult[]>, cancellation);

    public Task<LinkedResult> LinkedAsync(LinkedCommand linked, CancellationToken cancellation) =>
        ExecuteAsync(new { linked, fixture }, ScannerReport.Read<LinkedResult>, cancellation);

    public async Task<ScannerReport> RunAsync(Workspace workspace, Selection[] selected, CancellationToken cancellation,
        string? approval = null)
    {
        var roots = workspace.Sources.Where(item => item.Source.Kind == SourceKind.Skills && !item.OptionalMissing).ToArray();
        var sources = roots.Where(item => item.Issue is null && item.Source.Agent != "Codex cache")
            .Select(item => new
            {
                root = item.Source.Agent == "Claude plugins" ? Path.Combine(item.Source.Path, "marketplaces") : item.Source.Path,
                agent = item.Source.Agent == "Claude plugins" ? "Claude marketplace" : item.Source.Agent,
                paths = item.Files.Where(file => file.Seen.Hash is not null && (item.Source.Agent != "Claude plugins" ||
                    file.Seen.Path.StartsWith(Path.Combine(item.Source.Path, "marketplaces") + Path.DirectorySeparatorChar,
                        StringComparison.OrdinalIgnoreCase))).Select(file => file.Seen.Path)
            });
        var report = await ExecuteAsync(new { sources, selected, fixture, approval }, ScannerReport.Read<ScannerReport>, cancellation);
        List<string> errors = [.. report.Errors];
        foreach (var item in roots)
        {
            if (item.Issue is not null)
                errors.Add($"{item.Source.Agent} excluded · {item.Issue}");
            else if (item.Source.Agent == "Codex cache")
                errors.Add("Codex cache excluded · managed by the plugin manager");
            else if (item.Source.Agent == "Claude plugins")
                errors.Add("Claude plugins · marketplace sources only. Cached installations excluded.");
            else if (item.SkippedLinks > 0)
                errors.Add($"{item.Source.Agent} · {item.SkippedLinks} linked paths skipped");
        }
        return report with { Errors = [.. errors] };
    }

    private async Task<T> ExecuteAsync<T>(object request, Func<Stream, T> read, CancellationToken cancellation)
    {
        var info = new ProcessStartInfo("python")
        {
            ArgumentList = { "-I", "-B", script },
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        using var process = new Process { StartInfo = info };
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        limit.CancelAfter(TimeSpan.FromMinutes(3));
        try
        {
            process.Start();
            using var stop = limit.Token.Register(() =>
            {
                if (!process.HasExited)
                    process.Kill(entireProcessTree: true);
            });
            var output = new MemoryStream();
            var copying = process.StandardOutput.BaseStream.CopyToAsync(output, limit.Token);
            var diagnostics = process.StandardError.BaseStream.CopyToAsync(Stream.Null, limit.Token);
            await JsonSerializer.SerializeAsync(process.StandardInput.BaseStream, request, JsonSerializerOptions.Web, limit.Token);
            process.StandardInput.Close();
            await Task.WhenAll(copying, diagnostics, process.WaitForExitAsync(limit.Token));
            if (process.ExitCode != 0)
                throw new ArgumentException("Scanner unavailable. Check Python, Git and the installed Codex skill-updates script.");
            output.Position = 0;
            return read(output);
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            throw new ArgumentException("The upstream check exceeded three minutes. Select fewer repositories.");
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or JsonException or IOException)
        {
            throw new ArgumentException("Scanner unavailable or returned an incompatible report. Check Python and skill-updates.");
        }
    }
}
