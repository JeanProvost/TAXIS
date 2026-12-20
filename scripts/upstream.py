"""Use the installed skill checker only on explicitly selected local inventory records."""
import hashlib
import json
import os
import posixpath
import re
from pathlib import Path, PurePosixPath
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

# Git output and its pages are held in memory, so one review stays bounded.
REVIEW_LIMIT = 64_000_000
AREAS = ("Automatic", "Installed", "New", "Other", "Reference")
# Keys are the installed scanner's own patterns. Anything it adds later stays visible as Other.
CATEGORIES = {
    "hook changed": "Hooks", r"[\"']?hooks?[\"']?\s*:": "Hooks",
    r"permissions?|allow[-_ ]?list|allowed[-_ ]?tools|[\"']allow[\"']": "Permissions",
    r"\.ssh": "Credentials", "id_rsa": "Credentials", "token": "Credentials", "secret": "Credentials",
    r"api[_-]?key": "Credentials",
    "curl": "Downloads", "wget": "Downloads", "Invoke-WebRequest": "Downloads", "iwr": "Downloads",
    "eval": "Execution", r"exec\(": "Execution", "base64": "Execution",
    r"env\[": "Environment", r"os\.environ": "Environment", r"\$env:": "Environment",
    "https?://": "Addresses",
}
CATEGORY_ORDER = ("Hooks", "Permissions", "Credentials", "Downloads", "Execution", "Environment", "Addresses", "Other")
HOOK = re.compile(r"(?:^|/)hooks?(?:[./_-]|$)", re.I)
AGENT_CONFIG = {"plugin.json", "marketplace.json", "settings.json", "settings.local.json", ".mcp.json", "mcp.json"}
REFERENCE = {"test", "tests", "__tests__", "doc", "docs", "example", "examples", "benchmark", "benchmarks", "evals", "fixtures", "i18n"}
SCRIPTS = {".py", ".js", ".mjs", ".cjs", ".ts", ".sh", ".ps1", ".bat", ".cmd", ".rb", ".pl", ".go", ".rs"}


def git_bytes(folder, *args, timeout=10):
    result = subprocess.run(["git", "--no-optional-locks", *args], cwd=folder, capture_output=True, timeout=timeout)
    if result.returncode:
        raise ValueError("Git metadata unavailable")
    return result.stdout


def git(folder, *args, timeout=10):
    text = git_bytes(folder, *args, timeout=timeout).decode("utf-8", "replace")
    return text.replace("\r\n", "\n").replace("\r", "\n").rstrip("\n")


def checkout(root, skill):
    if not skill.is_relative_to(root) or not skill.is_file() or skill.resolve() != skill:
        raise ValueError("Skill moved or missing")
    for folder in skill.parents:
        metadata = folder / ".git"
        if metadata.exists():
            if not metadata.is_dir() or metadata.resolve() != metadata:
                raise ValueError("Linked checkouts are excluded")
            return folder
        if folder == root:
            break
    return None


def group(sources, errors):
    groups = {}
    for source in sources:
        root = Path(source["root"])
        for name in source["paths"]:
            skill = Path(name)
            try:
                repo = checkout(root, skill)
            except (OSError, ValueError):
                errors.append(f"Unavailable or linked skill: {skill}")
                continue
            item = groups.setdefault(repo, {}).setdefault(skill.parent, {
                "name": skill.parent.name, "path": str(skill.parent), "agents": []})
            if source["agent"] not in item["agents"]:
                item["agents"].append(source["agent"])
    return groups


def remote_url(url, fixture):
    github = re.fullmatch(r"git@github\.com:([\w.-]+/[\w.-]+)", url)
    if github:
        url = "https://github.com/" + github[1]
    parsed = urlsplit(url)
    if fixture:
        if not Path(url).resolve().is_relative_to(Path(fixture)):
            raise ValueError("Fixture remote outside test directory")
    elif (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
          or parsed.query or parsed.fragment or "\\" in url or any(c.isspace() for c in url)):
        raise ValueError("Only credential-free HTTPS remotes are supported")
    return url


def target(repo, fixture):
    branch = git(repo, "branch", "--show-current")
    tracking = git(repo, "for-each-ref", "--format=%(upstream:remotename)%09%(upstream:remoteref)",
                   f"refs/heads/{branch}") if branch else ""
    remote, _, merge = tracking.partition("\t")
    if not remote or not merge.startswith("refs/heads/"):
        remote, merge = "origin", ""
    url = git(repo, "config", "--local", "--no-includes", "--get", f"remote.{remote}.url")
    return remote_url(url, fixture), branch, merge


def review_files(scratch, base, target):
    """Return every changed file with its whole diff. Raise when any part cannot be accounted for."""
    diff = ("-c", "core.quotePath=false", "diff", "--no-textconv", "--no-ext-diff", "--no-renames", "--no-color",
            "--ignore-submodules=none", "--submodule=short")
    # Raw bytes keep carriage returns, which text mode would turn into line breaks.
    entries = git_bytes(scratch, *diff, "--raw", "--no-abbrev", "-z", base, target, timeout=60).split(b"\0")[:-1]
    patch = git_bytes(scratch, *diff, "--full-index", "--src-prefix=a/", "--dst-prefix=b/", "--unified=3",
                      base, target, timeout=60)
    if len(patch) > REVIEW_LIMIT:
        raise ValueError("The diff exceeds the review limit")
    sections = re.split(rb"(?m)^(?=diff --git )", patch)
    if sections.pop(0):
        raise ValueError("Unexpected diff header")
    files = []
    for details, path in zip(entries[::2], entries[1::2], strict=True):
        old_mode, new_mode, _, _, status = details.decode("ascii").lstrip(":").split(" ")
        header = b"diff --git a/" + path + b" b/" + path + b"\n"
        content = b""
        # A type change, such as a file becoming a link, has two sections for one path.
        while sections and sections[0].startswith(header):
            content += sections.pop(0)
        if not content:
            raise ValueError("A changed file has no diff")
        kind = "Text"
        if "160000" in (old_mode, new_mode):
            kind = "Submodule"
        elif re.search(rb"(?m)^Binary files ", content):
            kind = "Binary"
        try:
            text, name = content.decode("utf-8"), path.decode("utf-8")
        except UnicodeDecodeError:
            kind, text, name = "Encoding", content.decode("utf-8", "replace"), path.decode("utf-8", "replace")
        files.append(dict(path=name, status=status[0], kind=kind, old_mode=old_mode, new_mode=new_mode, text=text))
    if sections:
        raise ValueError("A diff section has no changed file")
    return files, hashlib.sha256(patch).hexdigest()


def added_lines(text):
    lines, number = {}, None
    for line in text.split("\n"):
        hunk = re.match(r"@@ -\d+(?:,\d+)? \+(\d+)", line)
        if hunk or line.startswith("diff --git "):
            number = int(hunk[1]) if hunk else None
        elif number is not None and line[:1] in ("+", " "):
            if line[0] == "+":
                lines[number] = line[1:]
            number += 1
    return lines


def evidence_gap(result):
    if result.get("files") is None:
        return "A complete review is unavailable. Review this update manually."
    for file in result["files"]:
        if file["kind"] != "Text":
            return f"{file['path']} can't be shown completely as text ({file['kind'].lower()}). Review this update manually."
    contents = {file["path"]: file["text"] for file in result["files"]}
    added = {}
    for flag in result["flags"]:
        path, line = flag["file"], flag["line"]
        if path not in contents:
            return "Review incomplete. A flagged file is missing from the diff."
        if line is None:
            continue
        if path not in added:
            added[path] = added_lines(contents[path])
        text = added[path].get(line)
        if text is None or flag["pattern"] != "hook changed" and not re.search(flag["pattern"], text, re.I):
            return "Review incomplete. A flagged line could not be located in the diff."
    return None


def skill_of(path, folders):
    """The deepest skill folder that contains a path."""
    for parent in PurePosixPath(path).parents:
        if str(parent) in folders:
            return str(parent)
    return None


def area_of(path, before, after):
    # Anything that can run by itself is sorted first, even inside a skill or a test folder.
    item = PurePosixPath(path.lower())
    if HOOK.search(path) or item.name in AGENT_CONFIG:
        return "Automatic"
    folder = skill_of(path, before | after)
    if folder is not None:
        return "Installed" if folder in before else "New"
    return "Reference" if REFERENCE & set(item.parts[:-1]) or item.suffix == ".md" else "Other"


SETTINGS = {".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".jsonc"}


def evidence_context(path, area, pattern, text):
    item = PurePosixPath(path.lower())
    if area == "Automatic":
        return "Automatic"
    if pattern == "eval" and re.search("retrieval", text, re.I) and not re.search("eval", re.sub("retrieval", "", text, flags=re.I), re.I):
        return "Substring"
    if item.name == "skill.md":
        return "Instructions"
    if REFERENCE & set(item.parts[:-1]):
        return "Examples"
    if item.suffix in SCRIPTS:
        return "Scripts"
    if item.suffix in SETTINGS:
        return "Settings"
    return "Documentation" if item.suffix in {".md", ".rst", ".txt"} else "Other"


def group_flags(flags, files, before, after):
    """Sort every flag by place and type. Grouping never drops or clears a flag."""
    index = {file["path"]: number for number, file in enumerate(files)}
    groups, lines, signatures = {}, {}, {}

    def batch(path, file):
        # A per-report number lets the UI collapse identical matches without copying text into the summary.
        if file["whole"] or any(line not in lines.get(path, {}) for line in file["lines"]):
            return None
        signature = tuple(sorted(file["matches"]))
        return signatures.setdefault(signature, len(signatures))
    for flag in flags:
        path = flag["file"]
        area = area_of(path, before, after)
        if path in index and path not in lines:
            lines[path] = added_lines(files[index[path]].get("text", ""))
        context = evidence_context(path, area, flag["pattern"], lines.get(path, {}).get(flag["line"], ""))
        key = area, CATEGORIES.get(flag["pattern"], "Other"), context
        file = groups.setdefault(key, {}).setdefault(path, {"lines": set(), "patterns": set(), "whole": False, "count": 0, "matches": []})
        file["count"] += 1
        file["patterns"].add(flag["pattern"])
        if flag["line"] is None:
            file["whole"] = True
        else:
            file["lines"].add(flag["line"])
            file["matches"].append((flag["pattern"], lines.get(path, {}).get(flag["line"], "")))
    return [{"area": area, "category": category, "context": context, "files": [
                {"path": path, "file": index.get(path), "count": file["count"], "batch": batch(path, file), "lines": sorted(file["lines"]), "whole": file["whole"],
                 "patterns": sorted(file["patterns"])} for path, file in sorted(members.items())]}
            for (area, category, context), members in sorted(groups.items(), key=lambda item: (
                AREAS.index(item[0][0]), CATEGORY_ORDER.index(item[0][1])))]


def frontmatter(text):
    """Split SKILL.md into top-level fields and instructions without interpreting YAML values."""
    text = text.removeprefix("\ufeff").replace("\r\n", "\n")
    header = re.match(r"---[ \t]*\n(.*?\n)?---[ \t]*(?:\n|$)", text, re.S)
    if not header:
        return {}, text
    values, name = {}, None
    for line in (header[1] or "").split("\n"):
        field = re.match(r"([A-Za-z_][\w-]*)[ \t]*:[ \t]*(.*)$", line)
        if field:
            name = field[1]
            values.setdefault(name, []).append(re.sub(r"^[>|][+-]?\d*$", "", field[2].strip()))
        elif name and line.strip():
            values[name].append(line.strip())
    return {name: " ".join(filter(None, parts)) for name, parts in values.items()}, text[header.end():]


def inventory(scratch, revision):
    entries = git_bytes(scratch, "ls-tree", "-r", "-t", "-l", "-z", revision, timeout=60)
    blobs, trees = {}, {}
    for entry in entries.split(b"\0")[:-1]:
        metadata, raw = entry.split(b"\t", 1)
        mode, kind, oid, size = metadata.decode("ascii").split()
        path = raw.decode("utf-8")
        if kind == "tree":
            trees[path] = oid
        elif kind == "blob":
            blobs[path] = (mode, oid, int(size))
    folders = {str(PurePosixPath(path).parent) for path in blobs if PurePosixPath(path).name == "SKILL.md"}
    return folders, trees, blobs


def shared_references(scratch, folders, blobs, shared):
    """Read committed text only. Literal paths are evidence of a reference, not proof of use."""
    found = {}
    if not shared:
        return found, False
    sources, size, skipped = [], 0, False
    for path, (mode, oid, length) in blobs.items():
        folder = skill_of(path, folders)
        if folder is None or PurePosixPath(path).suffix.lower() not in SCRIPTS | SETTINGS | {".md"}:
            continue
        if mode == "120000" or size + length > REVIEW_LIMIT:
            skipped = True
            continue
        sources.append((path, folder, oid))
        size += length
    if not sources:
        return found, skipped
    ids = "".join(oid + "\n" for _, _, oid in sources)
    result = subprocess.run(["git", "cat-file", "--batch"], cwd=scratch, input=ids.encode(),
                            capture_output=True, timeout=60)
    if result.returncode:
        return found, True
    offset = 0
    for path, folder, oid in sources:
        end = result.stdout.index(b"\n", offset)
        header = result.stdout[offset:end].decode().split()
        if header[:2] != [oid, "blob"]:
            return found, True
        offset = end + 1 + int(header[2])
        text = result.stdout[end + 1:offset].decode("utf-8", "replace")
        offset += 1
        for token in re.findall(r"[\w./@-]+", text.replace("\\", "/")):
            if "." not in token or token.startswith("/"):
                continue
            for root in ("", posixpath.dirname(path), folder):
                candidate = posixpath.normpath(posixpath.join(root, token))
                if candidate in shared and candidate in blobs:
                    found.setdefault(folder, set()).add(shared[candidate])
    return found, skipped


def skill_impact(scratch, base, target, result):
    before, old_trees, old_files = inventory(scratch, base)
    after, new_trees, new_files = inventory(scratch, target)
    folders = before | after
    changed, shared, flagged = {}, {}, {}
    for index, file in enumerate(result["files"]):
        folder = skill_of(file["path"], folders)
        if folder is None:
            shared[file["path"]] = index
        else:
            changed.setdefault(folder, []).append(file["path"])
    for flag in result["flags"]:
        flagged.setdefault(skill_of(flag["file"], folders), set()).add((flag["file"], flag["line"]))
    old_refs, old_partial = shared_references(scratch, before, old_files, shared)
    new_refs, new_partial = shared_references(scratch, after, new_files, shared)

    def read(files, folder):
        oid = files[posixpath.join(folder, "SKILL.md").removeprefix("./")][1]
        return frontmatter(git_bytes(scratch, "cat-file", "blob", oid).decode("utf-8", "replace"))

    root = Path(result["path"])
    tracked = {Path(skill["path"]).relative_to(root).as_posix() for skill in result["skills"]}
    arrivals, departures = after - before, before - after
    moves, candidates = {}, {}
    for source in sorted(departures - {"."}):
        name = PurePosixPath(source).name
        same = sorted(p for p in arrivals if PurePosixPath(p).name == name)
        identical = sorted(p for p in arrivals if new_trees.get(p) == old_trees[source])
        candidates[source] = same or identical
        if len(same) == 1 and sum(PurePosixPath(p).name == name for p in departures) == 1:
            destination = same[0]
            if destination in identical:
                moves[source] = (destination, "Moved")
            elif (old_files[source + "/SKILL.md"] == new_files[destination + "/SKILL.md"] or
                  read(old_files, source)[0].get("name") == read(new_files, destination)[0].get("name") == name):
                moves[source] = (destination, "ProbableMove")
        elif not same and len(identical) == 1 and sum(old_trees.get(p) == old_trees[source] for p in departures) == 1:
            moves[source] = (identical[0], "Moved")
    # Never consume one arrival for two departures.
    destinations = [destination for destination, _ in moves.values()]
    moves = {key: pair for key, pair in moves.items() if destinations.count(pair[0]) == 1}
    moved = {destination for destination, _ in moves.values()}
    skills = []
    for folder in sorted(folders - moved):
        files = changed.get(folder, [])
        name = root.name if folder == "." else PurePosixPath(folder).name
        change = "Added" if folder in arrivals else "Removed" if folder in departures else "Changed" if files else "Unchanged"
        destination, change = moves.get(folder, (folder, change))
        matches = [destination] if folder in moves else [p for p in candidates.get(folder, []) if p not in moved]
        if folder in moves:
            paths = {posixpath.relpath(path, folder) for path in files}
            paths.update(posixpath.relpath(path, destination) for path in changed.get(destination, []))
            files = [path for path in paths if old_files.get(folder + "/" + path) != new_files.get(destination + "/" + path)]
        refs = old_refs.get(folder, set()) | new_refs.get(destination, set())
        skill = dict(folder=folder, name=name, change=change, tracked=folder in tracked, files=len(files),
                     scripts=sum(PurePosixPath(path).suffix.lower() in SCRIPTS for path in files),
                     flagged=len(flagged.get(destination, ())), instructions=False, fields=[], matches=matches,
                     references=sorted(refs))
        if change in ("Changed", "ProbableMove") or (change == "Removed" and len(matches) == 1):
            (old, old_body), (new, new_body) = read(old_files, folder), read(new_files, matches[0] if matches else destination)
            skill["instructions"] = old_body != new_body
            skill["fields"] = [dict(name=key, before=old.get(key), after=new.get(key))
                               for key in dict.fromkeys([*old, *new]) if old.get(key) != new.get(key)]
        elif change == "Added":
            skill["fields"] = [dict(name=key, before=None, after=value) for key, value in read(new_files, folder)[0].items()
                               if key != "name"]
        skills.append(skill)
    linked = {index for skill in skills for index in skill["references"]}
    return dict(skills=skills, shared=len(shared), untraced=sorted(set(shared.values()) - linked),
                partial=old_partial or new_partial), group_flags(result["flags"], result["files"], before, after)


def review_gap(repo, scratch, result, merge):
    if not result["branch"] or not merge:
        return "A checked-out branch with upstream tracking is required."
    if result["dirty"]:
        return "The working tree has local changes."
    if result.get("warning") or result["base"] != result["current_sha"] or result["ahead"]:
        return "Fast-forward ancestry could not be verified."
    if not result["behind"]:
        return "No incoming changes."
    if Path(git(repo, "rev-parse", "--show-toplevel")) != repo:
        return "Checkout path differs from the selected repository."
    config = git(repo, "config", "--local", "--no-includes", "--name-only", "--list")
    if re.search(r"^(include(if)?\.|filter\.|url\.|branch\..+\.mergeoptions$|core\.worktree$)", config, re.I | re.M):
        return "Custom checkout configuration requires a manual update."
    gap = evidence_gap(result)
    if gap:
        return gap
    remote = git(repo, "config", "--local", "--get", f"branch.{result['branch']}.remote")
    evidence = [str(repo), result["remote"], result["branch"], merge, result["current_sha"], result["upstream_sha"],
                remote, result["skills"], result["flags"], result["digest"]]
    result["evidence"] = hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest()
    return None


def apply_update(repo, scratch, result, fixture, tracking, approved, crlf):
    if result.get("blocked") or result.get("evidence") != approved:
        return result.get("blocked") or "The reviewed revisions or tracking details changed. Fetch again."
    head, destination = result["current_sha"], result["upstream_sha"]
    # Import only the verified object from the isolated fetch. Do not pull a moving branch.
    os.environ["GIT_ALLOW_PROTOCOL"] = "file"
    git(repo, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance",
        "--no-recurse-submodules", str(scratch), destination)
    config = ("-c", f"core.autocrlf={crlf}", "-c", "core.fsmonitor=false")
    if (target(repo, fixture) != tracking or git(repo, "rev-parse", "HEAD") != head
            or git(repo, *config, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")
            or git(repo, "merge-base", head, destination) != head):
        return "The checkout changed. Fetch again before updating."
    git(repo, *config, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", destination)
    if git(repo, "rev-parse", "HEAD") != destination or target(repo, fixture) != tracking:
        return "Final HEAD verification failed. Inspect the checkout before continuing."
    result["applied"] = True
    return None


def scan(check, repo, skills, url, branch, merge, default_crlf, fixture, approved):
    # A private Git directory isolates fetch refs, hooks and repository configuration.
    with TemporaryDirectory() as temp:
        scratch = Path(temp)
        git(scratch, "init", "--quiet", "--template=")
        crlf = git(repo, "config", "--local", "--no-includes", "--default", default_crlf, "--get", "core.autocrlf")
        git(scratch, "config", "core.autocrlf", crlf)
        metadata = scratch / ".git"
        original = repo / ".git"
        for name in ("objects", "index", "shallow"):
            if (original / name).resolve() != original / name:
                raise ValueError("Linked metadata")
        (metadata / "objects/info/alternates").write_text(
            (original / "objects").as_posix() + "\n", encoding="utf-8", newline="\n")
        for name in ("index", "shallow"):
            if (original / name).is_file():
                shutil.copyfile(original / name, metadata / name)
        head = git(repo, "rev-parse", "--verify", "HEAD")
        if branch:
            git(scratch, "symbolic-ref", "HEAD", "refs/heads/" + branch)
            git(scratch, "update-ref", "HEAD", head)
        else:
            git(scratch, "update-ref", "--no-deref", "HEAD", head)
        git(scratch, "remote", "add", "origin", url)
        if merge:
            git(scratch, "config", f"branch.{branch}.remote", "origin")
            git(scratch, "config", f"branch.{branch}.merge", merge)
        else:
            git(scratch, "config", "remote.origin.fetch", "+HEAD:refs/remotes/origin/HEAD")
        git(scratch, "config", "core.worktree", str(repo))
        result = check(str(scratch), skills, 20)
        result["path"] = str(repo)
        if "error" in result:
            result["error"] = "Git check failed. Check access, tracking branch and history."
        else:
            if result["behind"]:
                try:
                    result["files"], result["digest"] = review_files(scratch, result["base"], result["upstream_sha"])
                except (ValueError, subprocess.TimeoutExpired):
                    result["files"] = None
                if result["files"] is not None and not approved:
                    try:
                        result["impact"], result["groups"] = skill_impact(scratch, result["base"], result["upstream_sha"], result)
                    except (ValueError, subprocess.TimeoutExpired):
                        result["impact"] = None
                        result["groups"] = group_flags(result["flags"], result["files"], set(), set())
            result["blocked"] = review_gap(repo, scratch, result, merge)
            if result["behind"] and result["blocked"] and not approved:
                result["evidence_gap"] = bool(evidence_gap(result))
            if approved:
                result["files"] = None
                result["blocked"] = apply_update(repo, scratch, result, fixture, (url, branch, merge), approved, crlf)
        return result


def blob(content):
    return hashlib.sha1(b"blob %d\0" % len(content) + content).hexdigest()


def compare_folder(scratch, commit, item):
    folder = Path(item["path"]).parent
    relative = item["folder"]
    if folder.resolve() != folder or not Path(item["path"]).is_file():
        return {"error": "The local folder moved or is linked."}
    if hashlib.sha256(Path(item["path"]).read_bytes()).hexdigest().upper() != item["hash"]:
        return {"error": "SKILL.md changed since the last scan. Scan again first."}
    try:
        tree = git(scratch, "rev-parse", "--verify", "--quiet",
                   f"{commit}^{{tree}}" if relative == "." else f"{commit}:{relative}")
        listing = git(scratch, "ls-tree", "-r", "-z", "--full-tree", tree)
    except ValueError:
        return {"error": "The linked folder no longer exists upstream."}
    upstream = {}
    for line in filter(None, listing.split("\0")):
        details, name = line.split("\t", 1)
        upstream[name] = details.split(" ")[2]
    if "SKILL.md" not in upstream:
        return {"error": "The linked folder no longer contains SKILL.md upstream."}
    changed = set(upstream)
    for path in folder.rglob("*"):
        if path.is_symlink() or path.is_junction():
            return {"error": "The local folder contains links."}
        if path.is_dir() or "__pycache__" in path.parts:
            continue
        name, content = path.relative_to(folder).as_posix(), path.read_bytes()
        # Compare content identities only. File modes do not survive on Windows.
        if upstream.get(name) in (blob(content), blob(content.replace(b"\r\n", b"\n"))):
            changed.discard(name)
        else:
            changed.add(name)
    return {"commit": commit, "tree": tree, "changed": len(changed), "files": sorted(changed)[:20]}


def compare(items, fixture):
    results = []
    for url in dict.fromkeys(item["repository"] for item in items):
        members = [item for item in items if item["repository"] == url]
        with TemporaryDirectory() as temp:
            scratch = Path(temp)
            try:
                git(scratch, "init", "--quiet", "--template=")
                git(scratch, "remote", "add", "origin", remote_url(url, fixture))
                # Names and hashes are enough here, so upstream file contents are not requested.
                git(scratch, "fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules",
                    "--filter=blob:none", "origin", "HEAD", timeout=60)
                commit = git(scratch, "rev-parse", "--verify", "FETCH_HEAD^{commit}")
            except (OSError, ValueError, subprocess.TimeoutExpired):
                results += [{"path": item["path"], "error": "Upstream unavailable. Check the repository address and access."}
                            for item in members]
                continue
            for item in members:
                try:
                    result = compare_folder(scratch, commit, item)
                except (OSError, ValueError, subprocess.TimeoutExpired):
                    result = {"error": "The local folder could not be compared."}
                results.append({"path": item["path"]} | result)
    return results


def main():
    request = json.load(sys.stdin.buffer)
    fixture = request.get("fixture")
    for key in list(os.environ):
        if key.startswith("GIT_"):
            del os.environ[key]
    default_crlf = git(Path.home(), "config", "--default", "false", "--get", "core.autocrlf")
    os.environ.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
                      GIT_ALLOW_PROTOCOL="file" if fixture else "https", GIT_TERMINAL_PROMPT="0",
                      GIT_NO_LAZY_FETCH="1", GIT_NO_REPLACE_OBJECTS="1", GIT_CONFIG_COUNT="2", GIT_CONFIG_KEY_0="http.followRedirects",
                      GIT_CONFIG_VALUE_0="false", GIT_CONFIG_KEY_1="core.hooksPath", GIT_CONFIG_VALUE_1=os.devnull)
    if "compare" in request:
        json.dump(compare(request["compare"], fixture), sys.stdout)
        return
    scanner = Path.home() / ".codex/skills/skill-updates/scripts/check_updates.py"
    check = runpy.run_path(str(scanner))["check"]
    errors = []
    groups = group(request["sources"], errors)
    unmanaged = list(groups.pop(None, {}).values())
    approved = {Path(item["path"]): item["remote"] for item in request["selected"]}
    results = []
    for repo, members in groups.items():
        if request["selected"] and repo not in approved:
            continue
        skills = list(members.values())
        record = dict(path=str(repo), skills=skills, agents=sorted({a for s in skills for a in s["agents"]}),
                      flags=[], diffs={})
        try:
            url, branch, merge = target(repo, fixture)
            record.update(remote=url, branch=branch, upstream=merge or "origin/HEAD")
            if approved:
                if approved.pop(repo) != url:
                    raise ValueError("Remote changed")
                record = scan(check, repo, skills, url, branch, merge, default_crlf, fixture, request.get("approval"))
        except (OSError, ValueError, subprocess.TimeoutExpired):
            record["error"] = "Check the remote, Git metadata and selected scope before trying again."
        results.append(record)
    if approved:
        errors.append("Some selected checkouts are no longer available. Refresh the scope.")
    json.dump(dict(repos=results, unmanaged=unmanaged, errors=errors), sys.stdout)


if __name__ == "__main__":
    main()
