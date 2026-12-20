using System.Text.Json;
using System.Text.Json.Serialization;

namespace Taxis;

internal sealed record Installation(string Name, string Path, string[] Agents);
internal sealed record Finding(string File, int? Line, string Pattern);
internal sealed record EvidenceFile(string Path, int? File, int[] Lines, bool Whole, int Count, int? Batch, string[] Patterns);
internal sealed record EvidenceGroup(string Area, string Category, string Context, EvidenceFile[] Files);
internal sealed record FieldChange(string Name, string? Before, string? After);
internal sealed record SkillImpact(string Folder, string Name, string Change, bool Tracked, int Files, int Scripts, int Flagged,
    bool Instructions, FieldChange[] Fields, string[] Matches, int[] References);
internal sealed record Impact(SkillImpact[] Skills, int Shared, int[] Untraced, bool Partial);
internal sealed record Checkout(
    string Path, Installation[] Skills, string[] Agents, Finding[] Flags,
    Dictionary<string, string[]> Diffs, string? Branch = null, bool? Dirty = null,
    string? CurrentSha = null, string? Upstream = null, string? UpstreamSha = null,
    int? Ahead = null, int? Behind = null, string? Warning = null, string? Error = null,
    string? Remote = null, string[]? Log = null, string[]? Tags = null,
    string? Base = null, string? Stat = null, string? Digest = null, ReviewFile[]? Files = null, Impact? Impact = null, EvidenceGroup[]? Groups = null, Guid? Artifact = null, string? Blocked = null,
    string? Evidence = null, bool Applied = false, bool EvidenceGap = false)
{
    public bool? CompleteEvidence => Behind is > 0 && Error is null
        ? Warning is null && Artifact is not null && !EvidenceGap
        : null;
}

internal sealed record ScannerReport(Checkout[] Repos, Installation[] Unmanaged, string[] Errors)
{
    public static T Read<T>(Stream input) =>
        JsonSerializer.Deserialize<T>(input, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
            RespectNullableAnnotations = true,
            RespectRequiredConstructorParameters = true,
            Converters = { new JsonStringEnumConverter(allowIntegerValues: false) }
        }) ?? throw new JsonException("Empty scanner report.");
}
