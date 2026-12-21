using System.Security.Cryptography;
using System.Text.Json.Serialization;
using Taxis;

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = AppContext.BaseDirectory,
    WebRootPath = "wwwroot/dist"
});
var testHome = builder.Configuration["fixture-home"];
var port = testHome is not null && int.TryParse(builder.Configuration["fixture-port"], out var fixturePort)
    && fixturePort is > 0 and <= 65535 ? fixturePort : 5186;
var address = $"127.0.0.1:{port}";
var localUrl = $"http://{address}";
builder.WebHost.UseUrls(localUrl);
builder.Configuration["AllowedHosts"] = "127.0.0.1;localhost";
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.Converters.Add(new JsonStringEnumConverter(allowIntegerValues: false)));
var home = testHome ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
var storage = testHome ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
var inventory = new LocalInventory(home, testHome);
builder.Services.AddSingleton(inventory);
builder.Services.AddSingleton(new UpstreamScanner(Path.Combine(builder.Environment.ContentRootPath, "upstream.py"), testHome));
builder.Services.AddSingleton(new WorkspaceStore(Path.Combine(storage, "TAXIS")));
builder.Services.AddSingleton<WorkspaceService>();
builder.Services.AddHttpClient("patch-notes", client => client.Timeout = TimeSpan.FromSeconds(30))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });

using var input = File.OpenRead(Path.Combine(builder.Environment.ContentRootPath, "Fixtures", "scan.json"));
var report = ScannerReport.Read<ScannerReport>(input);
ScanRoot[] roots = [new("Codex", "C:/Sample", true), new("Hermes", "C:/Demo/.hermes/skills", false)];
var reviews = Review.Build(report, roots).OrderBy(item => item.State).ToArray();

var app = builder.Build();
var session = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
app.Use(async (context, next) =>
{
    var request = context.Request;
    // The API accepts only the loopback address, so a localhost page could never open a session.
    if (request.Host.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase))
    {
        context.Response.Redirect(localUrl + request.PathBase + request.Path + request.QueryString, false, true);
        return;
    }
    context.Response.Headers.ContentSecurityPolicy = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'";
    if (request.Path.StartsWithSegments("/api"))
    {
        context.Response.Headers.CacheControl = "no-store";
        var origin = request.Headers.Origin;
        if (request.Host.Value != address ||
            (origin.Count > 0 && origin != localUrl) ||
            request.Headers["X-Taxis"] != (request.Path == "/api/session" ? "start" : session))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
    }
    try
    {
        await next();
    }
    catch (ArgumentException error) when (!context.Response.HasStarted)
    {
        context.Response.StatusCode = StatusCodes.Status400BadRequest;
        await context.Response.WriteAsJsonAsync(new { error = error.Message });
    }
    catch (InvalidDataException) when (!context.Response.HasStarted)
    {
        context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        await context.Response.WriteAsJsonAsync(new
        {
            error = "Workspace data is invalid. Preserve workspace.json, restore a valid copy and reload."
        });
    }
});
app.UseDefaultFiles();
app.UseStaticFiles();
app.MapGet("/api/session", () => new { session, suggestions = inventory.Suggestions });
app.MapPost("/api/notes/explain", (ExplanationRequest request, IHttpClientFactory clients, CancellationToken cancellation) =>
    testHome is null ? PatchExplanation.GenerateAsync(request, clients, cancellation)
        : throw new ArgumentException("External requests are disabled in fixtures."));
app.MapGet("/api/workspace", (WorkspaceService service) => service.Read());
app.MapPost("/api/rules/preview", (WorkspaceService service, CancellationToken cancellation) =>
    service.PreviewRulesAsync(cancellation));
app.MapPost("/api/rules/install", (Confirmation confirmation, WorkspaceService service, CancellationToken cancellation) =>
    service.ApplyAsync(confirmation, true, cancellation));
app.MapPost("/api/update", (Confirmation confirmation, WorkspaceService service, CancellationToken cancellation) =>
    service.ApplyAsync(confirmation, false, cancellation));
app.MapPost("/api/linked/check", (string[] paths, WorkspaceService service, CancellationToken cancellation) =>
    service.CheckLinkedAsync(paths, cancellation));
app.MapPost("/api/linked/preview", (LinkedRequest request, WorkspaceService service, CancellationToken cancellation) =>
    service.PreviewLinkedAsync(request, cancellation));
app.MapPost("/api/linked/apply", (Confirmation confirmation, WorkspaceService service, CancellationToken cancellation) =>
    service.ApplyLinkedAsync(confirmation, cancellation));
app.MapPost("/api/project", (ProjectRequest request, WorkspaceService service, CancellationToken cancellation) =>
    service.InspectAsync(request, cancellation));
app.MapPost("/api/lesson", (LessonReview request, WorkspaceService service, CancellationToken cancellation) =>
    service.ReviewLessonAsync(request, cancellation));
app.MapPost("/api/upstream", (Selection[] selected, WorkspaceService service, CancellationToken cancellation) =>
    service.UpstreamAsync(selected, cancellation));
app.MapPost("/api/artifact", (PageRequest request, WorkspaceService service, CancellationToken cancellation) =>
    service.ReadArtifactAsync(request, cancellation));
app.MapPost("/api/link", (LinkRequest request, WorkspaceService service, CancellationToken cancellation) =>
    service.LinkAsync(request, cancellation));
app.MapPost("/api/compare", (Selection[] selected, WorkspaceService service, CancellationToken cancellation) =>
    service.CompareAsync(selected, cancellation));
app.MapPost("/api/forget", (Removal removal, WorkspaceService service, CancellationToken cancellation) =>
    service.ForgetAsync(removal.Path, cancellation));
app.MapPost("/api/sources", (Registration[] sources, WorkspaceService service, CancellationToken cancellation) =>
    service.ScanAsync(sources, cancellation));
app.MapPost("/api/scan", (WorkspaceService service, CancellationToken cancellation) =>
    service.ScanAsync(null, cancellation));
app.MapPost("/api/review/{revision:guid}", (Guid revision, WorkspaceService service, CancellationToken cancellation) =>
    service.ReviewAsync(revision, cancellation));
app.MapGet("/api/local/{revision:guid}", (Guid revision, WorkspaceService service, CancellationToken cancellation) =>
    service.LocalComparisonAsync(revision, cancellation));
app.MapPost("/api/snapshots", (SnapshotPreference preference, WorkspaceService service, CancellationToken cancellation) =>
    service.SetSnapshotsAsync(preference, cancellation));
app.MapPost("/api/edit/preview", (MarkdownDraft draft, WorkspaceService service, CancellationToken cancellation) =>
    service.PreviewMarkdownAsync(draft, cancellation));
app.MapPost("/api/edit/save", (MarkdownConfirmation confirmation, WorkspaceService service, CancellationToken cancellation) =>
    service.SaveMarkdownAsync(confirmation, cancellation));
app.MapGet("/api/preview", () => new { roots, reviews, report.Errors });
await app.StartAsync();
try
{
    await app.Services.GetRequiredService<WorkspaceService>().RecoverPendingLinkedAsync();
}
catch (InvalidDataException)
{
    // The workspace endpoint reports invalid state without preventing the server from starting.
}
await app.WaitForShutdownAsync();
