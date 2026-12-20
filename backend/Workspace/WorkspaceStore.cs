using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;

namespace Taxis;

internal sealed class WorkspaceStore(string directory)
{
    private readonly string path = Path.Combine(directory, "workspace.json");
    private readonly string snapshots = Path.Combine(directory, "reviewed-snapshots");
    private readonly JsonSerializerOptions options = new()
    {
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true
    };

    public Workspace Load()
    {
        try
        {
            using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            var workspace = JsonSerializer.Deserialize<Workspace>(input, options);
            if (workspace is null || workspace.Sources.Any(row => row is null || row.Files.Any(file => file is null))
                || workspace.History.Any(entry => entry is null))
                throw new JsonException("Incomplete workspace.");
            return workspace;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return Workspace.Empty;
        }
        catch (JsonException error)
        {
            throw new InvalidDataException("Invalid workspace.", error);
        }
    }

    public Workspace Save(Workspace workspace, List<FileObservation>? captures = null)
    {
        var temporary = path + ".tmp";
        var previous = captures is { Count: > 0 } ? Load() : null;
        try
        {
            if (captures is not null)
                foreach (var file in captures)
                    Capture(file);
            Directory.CreateDirectory(directory);
            using (var output = File.Create(temporary))
                JsonSerializer.Serialize(output, workspace);
            File.Move(temporary, path, true);
        }
        catch (Exception error) when (previous is not null && error is (IOException or UnauthorizedAccessException or ArgumentException))
        {
            PruneSnapshots(previous);
            throw;
        }
        PruneSnapshots(workspace);
        return workspace;
    }

    private void Capture(FileObservation observation)
    {
        if (observation is not { Seen.Hash: { } hash, Content: { } content })
            return;
        try
        {
            if (ReadSnapshot(hash) is not null)
                return;

            Directory.CreateDirectory(directory);
            LocalInventory.CheckDirectory(directory);
            if (!Directory.Exists(snapshots))
            {
                if (OperatingSystem.IsWindows())
                {
                    using var identity = WindowsIdentity.GetCurrent();
                    var user = identity.User ?? throw new IOException("Current user unavailable.");
                    var permissions = new DirectorySecurity();
                    permissions.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
                    permissions.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl,
                        InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None,
                        AccessControlType.Allow));
                    new DirectoryInfo(snapshots).Create(permissions);
                }
                else
                    Directory.CreateDirectory(snapshots, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            }
            LocalInventory.CheckDirectory(snapshots);
            var destination = Path.Combine(snapshots, hash);
            var temporary = Path.Combine(snapshots, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    output.Write(content);
                File.Move(temporary, destination, true);
            }
            finally
            {
                File.Delete(temporary);
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ArgumentException("Could not save the reviewed snapshot. Check snapshot folder permissions.");
        }
    }

    public string? ReadSnapshot(string hash)
    {
        if (!SnapshotName(hash) || !Directory.Exists(snapshots))
            return null;
        try
        {
            LocalInventory.CheckDirectory(snapshots);
            var snapshot = Path.Combine(snapshots, hash);
            LocalInventory.RejectLink(File.GetAttributes(snapshot));
            using var stream = File.OpenRead(snapshot);
            if (stream.Length > LocalInventory.ReviewByteLimit)
                return null;
            var bytes = new byte[(int)stream.Length];
            stream.ReadExactly(bytes);
            return LocalInventory.Hash(bytes) == hash ? LocalInventory.ReviewText(bytes) : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private void PruneSnapshots(Workspace workspace)
    {
        if (!Directory.Exists(snapshots))
            return;
        try
        {
            LocalInventory.CheckDirectory(snapshots);
            var keep = workspace.SaveSnapshots ? workspace.Sources.SelectMany(row => row.Files)
                .Select(file => file.Reviewed).ToHashSet(StringComparer.Ordinal) : [];
            foreach (var file in new DirectoryInfo(snapshots).EnumerateFiles())
                if (SnapshotName(file.Name) && !keep.Contains(file.Name) ||
                    file.Extension == ".tmp" && Guid.TryParseExact(Path.GetFileNameWithoutExtension(file.Name), "N", out _))
                    file.Delete();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ArgumentException("Workspace saved. Could not remove unused snapshots. Check snapshot folder permissions.");
        }
    }

    private static bool SnapshotName(string value) => value.Length == 64 && value.All(Uri.IsHexDigit);
}
