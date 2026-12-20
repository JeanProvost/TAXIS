"""Generate an isolated two-revision Git history without modifying any installed skill."""
from pathlib import Path
import subprocess


def git(folder, *args, data=None):
    return subprocess.run(["git", *args], cwd=folder, input=data, capture_output=True,
                          check=True, timeout=15).stdout


def revision(message, changes):
    payload = f"commit refs/heads/main\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\ndata {len(message)}\n{message}\n"
    for path, text in changes.items():
        payload += f"M 100644 inline {path}\ndata {len(text)}\n{text}\n"
    return payload + "\n"


def cached_skill(root, plugin, version, text, folder="verify"):
    path = root / "fixture" / plugin / version / "skills" / folder / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text)
    return path


def create(home, complete=False):
    remote = home / "origin.git"
    root = home / "skills"
    repo = root / "release-tools"
    root.mkdir()
    git(home, "init", "--bare", "--initial-branch=main", str(remote))
    original = {f"{name}/SKILL.md": "Initial\n" for name in ("build", "deploy", "verify", "publish")}
    original["hooks/verify.py"] = "print('before')\nprint('same')\n"
    changes = {"hooks/verify.py": "print('before')\nprint('same')\nprint('new')\n",
               "notes.txt": "Release notes\n" if complete else "https://example.invalid\n",
               "build/SKILL.md": "---\ndescription: Validate releases\n---\n"}
    data = revision("Install four skills", original) + revision("Update validation", changes)
    git(remote, "fast-import", "--quiet", data=data.encode())
    git(root, "clone", str(remote), str(repo))
    git(repo, "switch", "-c", "installed", "HEAD~1")
    git(repo, "branch", "--set-upstream-to=origin/main")
    loose = root / "local"
    loose.mkdir()
    (loose / "SKILL.md").write_text("Local only")
    return repo


def history(home, name, before, after, entries=()):
    """Clone a repository one commit behind. None deletes a file. Entries add raw index modes such as links and submodules."""
    source, root = home / f"{name}-source", home / name
    source.mkdir()
    root.mkdir()
    git(source, "init", "--initial-branch=main")
    git(source, "config", "core.autocrlf", "false")
    for message, files, extra in (("Before", before, ()), ("After", after, entries)):
        for path, content in files.items():
            (source / path).parent.mkdir(parents=True, exist_ok=True)
            if content is None:
                (source / path).unlink()
            else:
                (source / path).write_bytes(content)
        git(source, "add", "--all")
        for mode, value, path in extra:
            git(source, "update-index", "--add", "--cacheinfo", f"{mode},{value},{path}")
        git(source, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", message)
    repo = root / "checkout"
    git(root, "-c", "core.autocrlf=false", "clone", "-c", "core.autocrlf=false", str(source), str(repo))
    git(repo, "switch", "-c", "installed", "HEAD~1")
    git(repo, "branch", "--set-upstream-to=origin/main")
    return source, repo
