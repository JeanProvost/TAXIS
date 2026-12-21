"""Run after npm run build and dotnet build. Requires Chrome on Windows."""
from hashlib import md5
from html import unescape
from http.client import HTTPConnection
import json
import shutil
import socket
import subprocess
from tempfile import TemporaryDirectory
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from argparse import ArgumentParser
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import upstream_fixture
from upstream import area_of, frontmatter, group_flags, local_folder, manifest, review_gap, swap_linked

BASE = ""
BUILD = Path("bin/Debug/net10.0").resolve()
CASES = {
    "release-tools": ("Flagged", "Flagged"),
    "archive-kit": ("IncompleteHistory", "Shallow history"),
    "writer": ("Detached", "Detached"),
    "reference": ("Truncated", "Partial diff"),
    "format-kit": ("Failed", "Failed"),
    "editor": ("Current", "Up to date"),
    "local-notes": ("Unmanaged", "Unmanaged"),
    "Hermes": ("Missing", "Missing root"),
}


def api(path, token="start", body=None):
    request = Request(BASE + "/api/" + path, headers={"X-Taxis": token, "Content-Type": "application/json"},
                      data=None if body is None else json.dumps(body).encode())
    with urlopen(request, timeout=20) as response:
        return json.load(response)


def browser(path, screenshot=None, width=1440):
    with TemporaryDirectory(dir="obj", ignore_cleanup_errors=True) as profile:
        return subprocess.check_output([
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            "--headless", "--disable-background-networking", "--no-first-run",
            f"--user-data-dir={profile}", "--virtual-time-budget=5000", f"--window-size={width},960",
            "--dump-dom" if not screenshot else "--screenshot=" + str(Path("obj", screenshot).resolve()),
            BASE + path
        ], timeout=25).decode("utf-8")


def interactive_browser(home, mode, width=1440):
    with TemporaryDirectory(dir="obj", ignore_cleanup_errors=True) as profile:
        return subprocess.check_output([
            "node", "scripts/verify_overview.mjs", BASE, str(home), str(Path(profile).resolve()), mode, str(width)
        ], timeout=150).decode("utf-8")


class ReviewTests(unittest.TestCase):
    def test_linked_backup_and_replacement_failure(self):
        for phase in ("backup", "verification"):
            with self.subTest(phase=phase), TemporaryDirectory(dir="obj") as temp:
                home = Path(temp).resolve()
                folder, transaction = home / "copy", home / "transaction"
                folder.mkdir()
                before, after = {"SKILL.md": b"Before\n"}, {"SKILL.md": b"After\n"}
                (folder / "SKILL.md").write_bytes(before["SKILL.md"])

                def read(path):
                    files = local_folder(path)
                    if phase == "backup" and path.name == "backup" or phase == "verification" and path == folder and files == after:
                        return {"SKILL.md": b"Failed verification"}
                    return files

                with patch("upstream.local_folder", side_effect=read):
                    with self.assertRaises(ValueError):
                        swap_linked(folder, transaction, before, after, home)
                if phase == "verification":
                    # Rollback preserves both sides when the installed bytes cannot be verified.
                    self.assertEqual(local_folder(transaction / "original"), before)
                    self.assertEqual(local_folder(folder), after)
                else:
                    self.assertEqual(local_folder(folder), before)
                    self.assertFalse((transaction / "original").exists())

    def test_ineligible_revisions(self):
        clean = dict(branch="main", dirty=False, current_sha="local", base="local", ahead=0, behind=1)
        for change, reason in [({"dirty": True}, "local changes"), ({"branch": ""}, "tracking"),
                               ({"warning": "shallow"}, "ancestry"), ({"base": "other"}, "ancestry"),
                               ({"ahead": 1}, "ancestry"), ({"behind": 0}, "No incoming")]:
            with self.subTest(change=change):
                self.assertIn(reason, review_gap(Path(), Path(), clean | change, "refs/heads/main"))

    def test_frontmatter(self):
        fields, body = frontmatter("\ufeff---\r\nname: kit\r\ndescription: >-\r\n  Use when\r\n  building\r\nallowed-tools:\r\n  - Bash\r\n---\r\nBody: text\r\n")
        self.assertEqual(fields, {"name": "kit", "description": "Use when building", "allowed-tools": "- Bash"})
        self.assertEqual(body, "Body: text\n")
        for text in ("No header\n", "---\nname: open\n", ""):
            self.assertEqual(frontmatter(text), ({}, text))

    def test_areas(self):
        before, after = {"skills/kit", "skills/kit/nested"}, {"skills/kit", "skills/fresh"}
        for path, area in {"hooks/run.py": "Automatic", "skills/kit/hooks/run.py": "Automatic", "tests/hook-run.js": "Automatic",
                           ".mcp.json": "Automatic", "plugins/a/.claude-plugin/plugin.json": "Automatic", "skills/kit/a.py": "Installed",
                           "skills/kit/nested/a.py": "Installed", "skills/kit/tests/a.py": "Installed", "skills/fresh/a.py": "New",
                           "skills/kitten/a.py": "Other", "src/a.py": "Other", "src/tests/a.py": "Reference", "README.md": "Reference"}.items():
            with self.subTest(path=path):
                self.assertEqual(area_of(path, before, after), area)
        self.assertEqual(area_of("src/a.py", {"."}, {"."}), "Installed")

    def test_review_context(self):
        lines = ["retrieval"] * 1000 + ["retrieval and eval(value)", "EVAL(x)"]
        patch = "@@ -0,0 +1,1002 @@\n" + "".join("+" + line + "\n" for line in lines)
        flags = [dict(file="run.py", line=i, pattern="eval") for i in range(1, 1003)]
        groups = group_flags(flags, [dict(path="run.py", text=patch)], set(), set())
        by_context = {group["context"]: group["files"][0] for group in groups}
        self.assertEqual(by_context["Scripts"]["lines"], [1001, 1002])
        self.assertEqual(by_context["Substring"]["lines"], list(range(1, 1001)))
        self.assertEqual(sum(file["count"] for file in by_context.values()), len(flags))
        self.assertEqual(len(by_context), 2)
        for path, context in [("hooks/test.py", "Automatic"), ("kit/SKILL.md", "Instructions"),
                              ("kit/settings.yaml", "Settings"), ("kit/examples/run.py", "Examples"),
                              ("guide.md", "Documentation")]:
            group, = group_flags([dict(file=path, line=1, pattern="token")], [dict(path=path)], {"kit"}, set())
            self.assertEqual(group["context"], context)

    def test_identical_evidence(self):
        paths = ["a.py", "b.py", "c.py"]
        files = [dict(path=path, text="@@ -0,0 +1 @@\n+" + line) for path, line in
                 zip(paths, ["eval(x)", "eval(x)", "eval(y)"])]
        group, = group_flags([dict(file=path, line=1, pattern="eval") for path in paths], files, set(), set())
        first, second, third = group["files"]
        self.assertEqual(first["batch"], second["batch"])
        self.assertNotEqual(first["batch"], third["batch"])
        self.assertEqual([file["file"] for file in group["files"]], [0, 1, 2])

    def test_unrecognized_pattern_is_kept(self):
        group, = group_flags([{"file": "a.py", "line": 4, "pattern": "future"}], [{"path": "a.py"}], set(), set())
        self.assertEqual((group["category"], group["files"][0]["lines"], group["files"][0]["patterns"]), ("Other", [4], ["future"]))


class Host(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = TemporaryDirectory(dir="obj")
        cls.addClassCleanup(temp.cleanup)
        cls.home = Path(temp.name).resolve()
        cls.start()

    @classmethod
    def start(cls):
        global BASE
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        BASE = f"http://127.0.0.1:{port}"
        host = subprocess.Popen(["dotnet", str(BUILD / "Taxis.dll"), "--fixture-home", str(cls.home),
                                 "--fixture-port", str(port)],
                                cwd=cls.home, stdout=subprocess.DEVNULL)
        cls.host = host
        cls.addClassCleanup(host.wait, timeout=5)
        cls.addClassCleanup(host.terminate)
        deadline = time.monotonic() + 15
        while host.poll() is None and time.monotonic() < deadline:
            try:
                session = api("session")
                if not Path(session["suggestions"][0]["path"]).is_relative_to(cls.home):
                    raise RuntimeError(f"Fixture port {port} already in use")
                cls.token = session["session"]
                return
            except URLError:
                time.sleep(0.2)
        raise RuntimeError("Preview failed to start within 15 seconds")

    def refused(self, endpoint, body):
        with self.assertRaises(HTTPError) as failure:
            api(endpoint, self.token, body)
        self.assertEqual(failure.exception.code, 400)
        failure.exception.close()


class ScanHistoryTests(Host):
    def test_localhost_redirects_to_loopback_address(self):
        port = int(BASE.rsplit(":", 1)[1])
        connection = HTTPConnection("127.0.0.1", port, timeout=20)
        self.addCleanup(connection.close)
        connection.request("GET", "/?preview", headers={"Host": f"localhost:{port}"})
        response = connection.getresponse()
        self.assertEqual((response.status, response.getheader("Location")), (307, BASE + "/?preview"))

    def test_inventory_history(self):
        root = self.home / "inventory"
        first = root / "first/SKILL.md"
        second = root / "second/SKILL.md"
        for path in (first, second):
            path.parent.mkdir(parents=True)
            path.write_text("Initial")
        initial = api("sources", self.token, [{"path": str(root), "kind": "Skills"}])
        registration = initial["history"][0]["scan"]
        self.assertEqual((registration["kind"], registration["skills"], registration["inventory"]["added"]),
                         ("Registration", 2, 0))
        store = self.home / "TAXIS/workspace.json"
        legacy = json.loads(store.read_text(encoding="utf-8"))
        legacy["History"][0].pop("Scan")
        store.write_text(json.dumps(legacy), encoding="utf-8")
        first.write_text("Edited")
        second.rename(root / "archived.txt")
        third = root / "third/SKILL.md"
        third.parent.mkdir()
        third.write_text("Added")
        result = api("scan", self.token, {})
        self.assertIsNone(result["history"][-1]["scan"])
        scan = result["history"][0]["scan"]
        counts = scan["inventory"]
        self.assertEqual((scan["kind"], scan["skills"], scan["status"]), ("Inventory", 2, "Complete"))
        self.assertEqual((counts["added"], counts["modified"], counts["removed"]), (1, 1, 1))
        self.assertEqual(counts["unknown"], 2)
        self.assertEqual(counts["classified"], 0)
        self.host.terminate()
        self.host.wait(timeout=5)
        self.start()
        self.assertEqual(api("workspace", self.token), result)
        html = interactive_browser(self.home, "history")
        self.assertLess(html.index("Local changes to review"), html.index("Scan coverage"))
        unchanged = api("scan", self.token, {})["history"][0]["scan"]
        self.assertNotEqual(unchanged["id"], scan["id"])
        self.assertEqual(unchanged["inventory"]["removed"], 0)
        root.rename(self.home / "missing")
        failure = api("scan", self.token, {})["history"][0]["scan"]
        self.assertEqual((failure["status"], failure["inventory"]), ("Failed", None))

    def test_unavailable_checkout(self):
        missing = [{"path": str(self.home / "gone"), "remote": str(self.home / "missing.git")}]
        report = api("upstream", self.token, missing)
        self.assertTrue(report["errors"])
        scan = report["history"][0]["scan"]
        self.assertEqual((scan["kind"], scan["status"]), ("Upstream", "Failed"))


class LocalReviewTests(Host):
    def setUp(self):
        for row in api("workspace", self.token)["sources"]:
            api("forget", self.token, {"path": row["source"]["path"]})
        api("snapshots", self.token, {"enabled": False})

    def track(self, path, kind="Instruction"):
        return api("sources", self.token, [{"path": str(path), "kind": kind}])

    def tracked(self, path, data=None):
        if data is None:
            data = api("workspace", self.token)
        return next(file for source in data["sources"] for file in source["files"] if Path(file["seen"]["path"]) == path)

    def comparison(self, tracked):
        return api("local/" + tracked["revision"], self.token)

    def test_stale_local_acknowledgment(self):
        document = self.home / "stale.md"
        document.write_bytes(b"Reviewed\n")
        self.track(document)
        document.write_bytes(b"Seen\n")
        pending = self.tracked(document, api("scan", self.token, {}))
        document.write_bytes(b"Changed after scan\n")
        self.refused("review/" + pending["revision"], {})
        self.assertTrue(self.tracked(document)["pending"])

    def test_snapshot_baseline_and_cleanup(self):
        folder = self.home / "snapshot-files"
        folder.mkdir()
        document = folder / "snapshot.md"
        document.write_bytes("Private reviewed text\r\n".encode("utf-8-sig"))
        self.track(document)
        root = self.home / "TAXIS" / "reviewed-snapshots"
        self.assertFalse(root.exists() and any(root.iterdir()))
        api("snapshots", self.token, {"enabled": True})
        api("scan", self.token, {})
        self.assertEqual(len(list(root.iterdir())), 1)
        document.write_bytes(b"First edit\n")
        first = self.tracked(document, api("scan", self.token, {}))
        self.assertEqual(self.comparison(first)["previous"], "Private reviewed text\r\n")
        document.write_bytes(b"Second edit\n")
        second = self.tracked(document, api("scan", self.token, {}))
        self.refused("review/" + first["revision"], {})
        comparison = self.comparison(second)
        self.assertEqual((comparison["previous"], comparison["current"]), ("Private reviewed text\r\n", "Second edit\n"))
        self.assertNotIn("Private reviewed text", json.dumps(api("workspace", self.token)))
        missing = folder.with_name("temporarily-unavailable")
        folder.rename(missing)
        failed = api("scan", self.token, {})
        self.assertIsNotNone(failed["sources"][0]["issue"])
        self.assertEqual(self.tracked(document, failed)["revision"], second["revision"])
        self.assertEqual(len(list(root.iterdir())), 1)
        missing.rename(folder)
        api("scan", self.token, {})
        self.host.terminate()
        self.host.wait(timeout=5)
        self.start()
        self.assertTrue(api("workspace", self.token)["saveSnapshots"])
        self.assertEqual(self.comparison(second), comparison)
        api("review/" + second["revision"], self.token, {})
        self.assertEqual([file.read_bytes() for file in root.iterdir()], [b"Second edit\n"])
        document.write_bytes(b"Third edit\n")
        self.assertEqual(self.comparison(self.tracked(document, api("scan", self.token, {})))["previous"], "Second edit\n")
        api("forget", self.token, {"path": str(document)})
        self.assertFalse(list(root.iterdir()))
        self.track(document)
        self.assertTrue(list(root.iterdir()))
        api("snapshots", self.token, {"enabled": False})
        self.assertFalse(list(root.iterdir()))

    def test_older_pending_workspace_and_git_baseline(self):
        document = self.home / "old.md"
        document.write_bytes(b"Reviewed without snapshots\n")
        self.track(document)
        document.write_bytes(b"Still pending\n")
        pending = self.tracked(document, api("scan", self.token, {}))
        workspace = self.home / "TAXIS" / "workspace.json"
        old = json.loads(workspace.read_bytes())
        old.pop("SaveSnapshots")
        workspace.write_text(json.dumps(old), encoding="utf-8")
        self.assertFalse(api("workspace", self.token)["saveSnapshots"])
        api("snapshots", self.token, {"enabled": True})
        api("scan", self.token, {})
        comparison = self.comparison(pending)
        self.assertTrue(comparison["previousPresent"])
        self.assertIsNone(comparison["previous"])
        self.assertEqual(comparison["current"], "Still pending\n")
        self.assertTrue(self.tracked(document)["pending"])

        _, checkout = upstream_fixture.history(self.home, "reviewed-git", {"AGENTS.md": b"Committed baseline\n"},
                                               {"AGENTS.md": b"Incoming unrelated\n"})
        tracked_file = checkout / "AGENTS.md"
        api("snapshots", self.token, {"enabled": False})
        self.track(checkout, "Project")
        tracked_file.write_bytes(b"Local edit\n")
        comparison = self.comparison(self.tracked(tracked_file, api("scan", self.token, {})))
        self.assertEqual(comparison["previous"], "Committed baseline\n")
        self.assertIn("local Git", comparison["previousSource"])

    def test_git_baseline_with_converted_line_endings(self):
        _, checkout = upstream_fixture.history(self.home, "crlf-git", {"AGENTS.md": b"Committed baseline\n"},
                                               {"AGENTS.md": b"Incoming unrelated\n"})
        tracked_file = checkout / "AGENTS.md"
        # Git for Windows with core.autocrlf=true checks out LF blobs as CRLF.
        tracked_file.write_bytes(b"Committed baseline\r\n")
        self.track(checkout, "Project")
        tracked_file.write_bytes(b"Local edit\r\n")
        comparison = self.comparison(self.tracked(tracked_file, api("scan", self.token, {})))
        self.assertEqual(comparison["previous"], "Committed baseline\r\n")
        self.assertIn("local Git", comparison["previousSource"])

    def test_markdown_preview_confirmation_and_stale_file(self):
        document = self.home / "editable.md"
        original = "Reviewed\r\nContext\r\n".encode("utf-8-sig")
        document.write_bytes(original)
        api("snapshots", self.token, {"enabled": True})
        self.track(document)
        revision = self.tracked(document)["revision"]
        preview = api("edit/preview", self.token, {"revision": revision, "text": "New\nContext\n"})
        self.assertEqual(preview["after"], "New\r\nContext\r\n")
        self.refused("edit/save", {"approval": preview["approval"], "confirmed": False})
        self.assertEqual(document.read_bytes(), original)
        external = "External\r\nContext\r\n".encode("utf-8-sig")
        document.write_bytes(external)
        self.refused("edit/save", {"approval": preview["approval"], "confirmed": True})
        self.assertEqual(document.read_bytes(), external)

        pending = self.tracked(document, api("scan", self.token, {}))
        preview = api("edit/preview", self.token, {"revision": pending["revision"], "text": "Reviewed\nContext\n"})
        saved = api("edit/save", self.token, {"approval": preview["approval"], "confirmed": True})
        self.assertEqual(document.read_bytes(), original)
        self.assertEqual(saved["history"][0]["action"], "Markdown saved")
        review = self.tracked(document, saved)
        self.assertNotEqual(review["revision"], pending["revision"])
        self.assertTrue(review["pending"])
        self.refused("edit/save", {"approval": preview["approval"], "confirmed": True})
        api("review/" + review["revision"], self.token, {})
        self.assertFalse(self.tracked(document)["pending"])

    def test_cache_replacements_and_read_only(self):
        root = self.home / ".codex" / "plugins" / "cache"
        original = upstream_fixture.cached_skill(root, "replacement", "1.0", b"Before\n")
        ambiguous = [upstream_fixture.cached_skill(root, "ambiguous", version, b"Prior\n") for version in ("1.0", "1.1")]
        api("snapshots", self.token, {"enabled": True})
        self.track(root, "Skills")
        for path in [original, *ambiguous]:
            path.unlink()
        original.parent.rmdir()
        updated = upstream_fixture.cached_skill(root, "replacement", "2.0", b"After\n")
        upstream_fixture.cached_skill(root, "ambiguous", "2.0", b"Next\n")
        data = api("scan", self.token, {})
        self.assertEqual(sum(file["pending"] for source in data["sources"] for file in source["files"]), 5)
        removed = self.tracked(original, data)
        added = self.tracked(updated, data)
        self.assertEqual(self.comparison(removed)["previous"], "Before\n")
        self.assertFalse(self.comparison(removed)["currentPresent"])
        self.assertEqual(self.comparison(added)["current"], "After\n")
        self.assertIn("Codex manages", self.comparison(added)["editRestriction"])
        self.refused("edit/preview", {"revision": added["revision"], "text": "Cannot overwrite\n"})
        self.track(updated)
        custom = next(row["files"][0] for row in api("workspace", self.token)["sources"] if row["source"]["kind"] == "Instruction")
        self.refused("edit/preview", {"revision": custom["revision"], "text": "Still managed\n"})
        for width in (1440, 390):
            html = interactive_browser(self.home, "history", width)
            self.assertIn("4 change groups · 5 files", html)
            self.assertEqual(html.count(">Cache replacement</em>"), 1)
            self.assertIn("Previous cache path", html)
            self.assertIn("New cache path", html)
        api("review/" + removed["revision"], self.token, {})
        self.assertTrue(self.tracked(updated)["pending"])


class PreviewTests(Host):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.report = api("preview", cls.token)
        cls.html = browser("/?preview")

    def outside_targets(self, *targets):
        excluded = (*targets, self.home / "TAXIS")
        return {file: (file.stat().st_mtime_ns, file.read_bytes()) for file in self.home.rglob("*")
                if file.is_file() and not any(file.is_relative_to(target) for target in excluded)}

    def test_origin(self):
        request = Request(BASE + "/api/workspace", headers={"X-Taxis": self.token, "Origin": "https://example.invalid"})
        with self.assertRaises(HTTPError) as rejected:
            urlopen(request, timeout=5)
        self.assertEqual(rejected.exception.code, 403)
        rejected.exception.close()

    def test_recovery(self):
        path = self.home / "TAXIS/workspace.json"
        path.parent.mkdir(exist_ok=True)
        original = path.read_bytes() if path.exists() else None
        try:
            for invalid in (b"{", b"{}", b'{"Sources":null,"History":[]}'):
                path.write_bytes(invalid)
                with self.assertRaises(HTTPError) as failed:
                    api("workspace", self.token)
                self.assertEqual(failed.exception.code, 503)
                failed.exception.close()
                self.assertEqual(path.read_bytes(), invalid)
        finally:
            if original is None:
                path.unlink()
            else:
                path.write_bytes(original)
        self.assertIn("sources", api("workspace", self.token))

    def test_inventory(self):
        with self.assertRaises(HTTPError) as failure:
            api("workspace")
        self.assertEqual(failure.exception.code, 403)
        failure.exception.close()
        self.assertIn("Add sources", browser("/"))
        browser("/", "onboarding.png")
        soul = self.home / "SOUL.md"
        skills = self.home / ".codex" / "skills"
        skill = skills / "skill-updates" / "SKILL.md"
        skill.parent.mkdir(parents=True)
        agents = self.home / ".codex" / "AGENTS.md"
        core = self.home / "agent-rules" / "core.md"
        core.parent.mkdir()
        core.write_text("Shared rules")
        block = "<!-- BEGIN agent-rules core: managed by install.ps1, edit core.md instead -->\nShared rules\n<!-- END agent-rules core -->"
        agents.write_text(block)
        real = Path.home() / ".codex/skills/skill-updates/SKILL.md"
        skill.write_bytes(real.read_bytes() if real.is_file() else b"Sample skill")
        soul.write_text("private baseline")
        data = api("sources", self.token, [{"path": str(path), "kind": kind}
                    for path, kind in [(soul, "Instruction"), (skills, "Skills"), (agents, "Global"), (core, "Core")]])
        def files(data):
            return [source["files"][0] for source in data["sources"]]
        self.assertFalse(any(item["pending"] for item in files(data)))
        self.assertEqual(files(data)[2]["seen"]["blockHash"], files(data)[3]["seen"]["hash"])
        soul.write_text("private edit one")
        agents.write_text(block + "\nPersonal")
        skill.write_bytes(skill.read_bytes() + b"\nEdited")
        first = files(api("scan", self.token, {}))
        self.assertEqual([item["pending"] for item in first], [True, True, True, False])
        self.assertEqual(first[2]["seen"]["blockHash"], first[2]["reviewedBlock"])
        self.host.terminate()
        self.host.wait(timeout=5)
        self.start()
        self.assertEqual(files(api("workspace", self.token)), first)
        html = interactive_browser(self.home, "history")
        self.assertIn("Personal edit", html)
        self.assertIn("Mark as reviewed", html)
        self.assertNotIn("private edit", html)
        browser("/", "dashboard.png")
        review = "review/" + first[0]["revision"]
        self.assertFalse(files(api(review, self.token, {}))[0]["pending"])
        soul.write_text("private edit two")
        agents.write_text(block.replace("Shared rules", "Changed rules"))
        skills.rename(self.home / "unavailable")
        result = api("scan", self.token, {})
        latest = files(result)
        self.assertTrue(latest[0]["pending"])
        self.assertNotEqual(latest[2]["seen"]["blockHash"], latest[2]["reviewedBlock"])
        self.assertTrue(result["sources"][1]["issue"])
        self.assertEqual(first[1], latest[1])
        with self.assertRaises(HTTPError) as stale:
            api(review, self.token, {})
        self.assertEqual(stale.exception.code, 400)
        stale.exception.close()
        with self.assertRaises(HTTPError) as outside:
            api("sources", self.token, [{"path": str(self.home.parent / "other.md"), "kind": "Instruction"}])
        self.assertEqual(outside.exception.code, 400)
        outside.exception.close()
        soul.unlink()
        self.assertIsNone(files(api("scan", self.token, {}))[0]["seen"]["hash"])

    def test_managed_targets(self):
        core = self.home / "agent-rules" / "core.md"
        codex = self.home / ".codex" / "AGENTS.md"
        claude = self.home / ".claude" / "CLAUDE.md"
        for path in (core, codex, claude):
            path.parent.mkdir(exist_ok=True)
        begin = "<!-- BEGIN agent-rules core: managed by install.ps1, edit core.md instead -->"
        end = "<!-- END agent-rules core -->"
        block = f"{begin}\nCommon\n{end}"
        core.write_text("Common")
        codex.write_text(block)
        claude.write_text(block.replace("Common", "Other"))
        def tracked(data, path):
            return next(row for row in data["sources"] if row["source"]["path"] == str(path))["files"][0]
        data = api("sources", self.token, [{"path": str(path), "kind": "Instruction"} for path in (core, codex, claude)])
        original = tracked(data, core)["seen"]["hash"]
        self.assertEqual(tracked(data, codex)["matchedCore"], original)
        self.assertIsNone(tracked(data, claude)["matchedCore"])
        claude.write_text(block)
        codex.write_text("Personal\n" + block)
        codex.with_suffix(".override.md").write_text("Local override")
        data = api("scan", self.token, {})
        target = tracked(data, codex)
        self.assertEqual(target["seen"]["blockHash"], original)
        self.assertTrue(target["seen"]["overridePresent"])
        self.assertNotEqual(target["reviewedPersonal"], target["seen"]["personalHash"])
        self.assertEqual(tracked(data, claude)["matchedCore"], original)
        core.write_text("New source")
        claude.write_text(block.replace("Common", "Edited destination"))
        data = api("scan", self.token, {})
        updated = tracked(data, claude)
        self.assertNotEqual(updated["seen"]["blockHash"], original)
        reviewed = api("review/" + updated["revision"], self.token, {})
        self.assertEqual(tracked(reviewed, claude)["matchedCore"], original)
        for invalid in (block + end, begin, end + begin):
            claude.write_text(invalid)
            seen = tracked(api("scan", self.token, {}), claude)["seen"]
            self.assertTrue(seen["invalidMarkers"])
            self.assertIsNone(seen["blockHash"])

    def test_project_inspection(self):
        project = self.home / "Atlas"
        nested = project / "client"
        nested.mkdir(parents=True)
        (project / "AGENTS.md").write_text("## Commands\nRun tests")
        (project / "CLAUDE.md").write_text("~~~\n@AGENTS.md\n~~~")
        (nested / "CLAUDE.md").write_text("Instructions\n@AGENTS.md")
        (nested / "AGENTS.md").write_text("Client")
        (nested / "AGENTS.override.md").write_text("Override")
        log = project / "LESSONS.md"
        example = "~~~md\n## Example\n**Applies to:** global\n~~~\n"
        entry = "## 2026-12-15 — Shared\n**Context:** private sample lesson\n**Applies to:** global\n"
        local = "## 2026-12-16 — Local\n**Applies to:** repo\n"
        log.write_text(example + entry + local, encoding="utf-8")
        api("sources", self.token, [{"path": str(project), "kind": "Project"}])
        scope = {"project": str(project), "directory": "client"}
        report = api("project", self.token, scope)
        root, child = report["layers"]
        self.assertTrue(root["commands"])
        self.assertIsNone(root["importLine"])
        self.assertEqual(child["importLine"], 2)
        self.assertTrue(child["override"])
        candidate, = report["lessons"]
        self.assertEqual(candidate["text"], entry.strip())
        decision = {"scope": scope, "hash": candidate["hash"]}
        history = api("lesson", self.token, decision)["history"]
        self.assertEqual(history[0]["action"], "Lesson reviewed")
        self.assertEqual(log.read_text(encoding="utf-8"), example + entry + local)
        self.assertNotIn("private sample lesson", (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8"))
        log.write_text(entry.replace("sample", "edited"), encoding="utf-8")
        self.assertNotEqual(api("project", self.token, scope)["lessons"][0]["hash"], candidate["hash"])
        for endpoint, body in [("lesson", decision), ("project", dict(scope, directory="..")),
                               ("project", dict(scope, project=str(self.home))), ("project", dict(scope, directory=str(nested)))]:
            with self.assertRaises(HTTPError) as rejected:
                api(endpoint, self.token, body)
            self.assertEqual(rejected.exception.code, 400)
            rejected.exception.close()

    def test_rules_install(self):
        core = self.home / "agent-rules/core.md"
        first = self.home / ".codex/AGENTS.md"
        second = self.home / ".claude/CLAUDE.md"
        for path in (core, first, second):
            path.parent.mkdir(exist_ok=True)
        block = "<!-- BEGIN agent-rules core: managed by install.ps1, edit core.md instead -->\nOld\n<!-- END agent-rules core -->"
        original = ("\ufeffPersonal café\r\n" + block + "\r\nNotes").encode()
        first.write_bytes(original)
        second.write_bytes(original)
        core.write_bytes("Révision".encode())
        api("sources", self.token, [{"path": str(path), "kind": "Instruction"} for path in (core, first, second)])
        def preview():
            result = api("rules/preview", self.token, {})
            self.assertEqual(len(result["targets"]), 2)
            self.assertNotIn("Personal", json.dumps(result))
            return dict(approval=result["approval"], confirmed=True, flagsAcknowledged=False)
        approval = preview()
        self.refused("rules/install", dict(approval, confirmed=False))
        second.write_bytes(original + b"New")
        stale = api("rules/install", self.token, approval)
        self.assertTrue(all("refused" in row["action"] for row in stale["outcomes"]))
        self.assertEqual(first.read_bytes(), original)
        self.refused("rules/install", approval)
        second.write_bytes(original + block.encode())
        self.refused("rules/preview", {})
        second.write_bytes(original)
        approval = preview()
        core.write_bytes(b"Changed")
        api("rules/install", self.token, approval)
        self.assertEqual(first.read_bytes(), original)
        core.write_bytes("Révision".encode())
        approval = preview()
        unchanged = self.outside_targets(first, second)
        with second.open("rb"):
            partial = api("rules/install", self.token, approval)
        self.assertIn("verified", partial["outcomes"][0]["action"])
        self.assertIn("failed", partial["outcomes"][1]["action"])
        self.assertEqual(second.read_bytes(), original)
        success = api("rules/install", self.token, preview())
        self.assertIn("verified", success["outcomes"][1]["action"])
        for target in (first, second):
            self.assertEqual(target.read_bytes(), original.replace(b"Old", "Révision".encode()))
        self.assertEqual(self.outside_targets(first, second), unchanged)
        self.assertNotIn("Révision", (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8"))

    def test_update(self):
        folder = self.home / "approved"
        folder.mkdir()
        repo = upstream_fixture.create(folder, complete=True)
        git = upstream_fixture.git
        before = git(repo, "rev-parse", "HEAD")
        api("sources", self.token, [{"path": str(repo.parent), "kind": "Skills"}])
        selection = [{"path": str(repo), "remote": str(folder / "origin.git")}]
        def fetch():
            report = api("upstream", self.token, selection)
            return next(row for row in report["reviews"] if row["path"] == str(repo))
        def approval():
            row = fetch()
            self.assertIsNotNone(row["approval"])
            self.assertIn("notes.txt", [item["path"] for item in row["repository"]["files"]])
            return dict(approval=row["approval"], confirmed=True, flagsAcknowledged=True)
        token = approval()
        self.refused("update", dict(token, flagsAcknowledged=False))
        token = approval()
        (repo / "notes.local").write_text("Local")
        self.assertIn("refused", api("update", self.token, token)["outcomes"][0]["action"])
        self.assertEqual(git(repo, "rev-parse", "HEAD"), before)
        (repo / "notes.local").unlink()
        token = approval()
        git(repo, "branch", "--unset-upstream")
        self.assertIn("refused", api("update", self.token, token)["outcomes"][0]["action"])
        self.assertIsNone(fetch()["approval"])
        git(repo, "branch", "--set-upstream-to=origin/main")
        token = approval()
        remote = folder / "origin.git"
        newer = upstream_fixture.revision("feat: verify release reports", {
            "verify/SKILL.md": "Use `/verify-report` - Check a release report\n"})
        git(remote, "fast-import", "--quiet", data=newer.replace("M 100644", "from refs/heads/main^0\nM 100644").encode())
        self.assertIn("refused", api("update", self.token, token)["outcomes"][0]["action"])
        self.assertEqual(git(repo, "rev-parse", "HEAD"), before)
        token = approval()
        unchanged = self.outside_targets(repo)
        success = api("update", self.token, token)
        self.assertEqual(self.outside_targets(repo), unchanged)
        self.assertEqual(success["outcomes"][0]["action"], "Updated and verified")
        notes = success["outcomes"][0]["notes"]
        skills = {skill["name"]: skill for skill in notes["skills"]}
        self.assertIn("description: Validate releases", skills["build"]["added"])
        self.assertIn("/verify-report", skills["verify"]["added"][0])
        self.assertEqual(skills["verify"]["removed"], ["Initial"])
        self.assertNotIn("print('new')", json.dumps(notes))
        self.assertEqual(api("workspace", self.token)["history"][0]["notes"], notes)
        interactive_browser(self.home, "notes", 390)
        self.assertEqual(git(repo, "rev-parse", "HEAD"), git(remote, "rev-parse", "HEAD"))
        self.refused("update", token)
        self.assertIsNone(fetch()["approval"])
        unrelated = upstream_fixture.revision("Separate history", {"example.md": "Other"})
        git(remote, "fast-import", "--quiet", data=unrelated.replace("heads/main", "heads/other").encode())
        git(repo, "fetch", "origin", "other:refs/remotes/origin/other")
        git(repo, "branch", "--set-upstream-to=origin/other")
        self.assertIsNone(fetch()["approval"])
        api("forget", self.token, {"path": str(repo.parent)})

    def test_upstream(self):
        repo = upstream_fixture.create(self.home)
        def snapshot():
            return {path: path.read_bytes() for path in repo.rglob("*") if path.is_file()}
        before = snapshot()
        api("sources", self.token, [{"path": str(repo.parent), "kind": "Skills"}])
        scope = api("upstream", self.token, [])
        ready = [item for item in scope["reviews"] if item["state"] == "Ready"]
        self.assertEqual(len(ready), 1)
        self.assertEqual(len(ready[0]["repository"]["skills"]), 4)
        self.assertTrue(any(row["state"] == "Unmanaged" for row in scope["reviews"]))
        selected = [{"path": str(repo), "remote": ready[0]["repository"]["remote"]}]
        report = api("upstream", self.token, selected)
        decisions = [row for row in report["reviews"] if row["repository"]]
        self.assertEqual(len(decisions), 1)
        self.assertEqual(decisions[0]["state"], "Flagged")
        result = decisions[0]["repository"]
        self.assertIsNone(result["blocked"])
        self.assertIsNotNone(decisions[0]["approval"])
        self.assertIn("notes.txt", [item["path"] for item in result["files"]])
        self.assertEqual(result["behind"], 1)
        self.assertFalse(result["dirty"])
        self.assertIn({"file": "hooks/verify.py", "pattern": "hook changed", "line": 3}, result["flags"])
        self.assertNotIn("notes.txt", result["diffs"])
        self.assertEqual(before, snapshot())
        activity = api("workspace", self.token)["history"][0]
        self.assertIn("Upstream", activity["action"])
        self.assertTrue(activity["scan"]["completeEvidence"])
        self.assertEqual(activity["scan"]["flags"], len(result["flags"]))
        self.assertNotIn(decisions[0]["approval"], json.dumps(activity))
        self.assertNotIn("print('new')", (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8"))
        (repo / "build/SKILL.md").write_text("Local changes")
        self.assertTrue(api("upstream", self.token, selected)["reviews"][0]["repository"]["dirty"])
        upstream_fixture.git(repo, "switch", "--detach")
        detached = api("upstream", self.token, selected)["reviews"][0]
        self.assertEqual(detached["state"], "Detached")
        self.assertIsNone(detached["approval"])
        self.assertEqual(detached["repository"]["behind"], 1)
        selected[0]["remote"] = "changed"
        self.assertEqual(api("upstream", self.token, selected)["reviews"][0]["state"], "Failed")
        rejected = api("upstream", self.token, [{"path": str(self.home.parent), "remote": "other"}])
        self.assertFalse(any(row["repository"] for row in rejected["reviews"]))
        self.assertTrue(rejected["errors"])

    def test_marketplace_scope(self):
        plugins = self.home / ".claude" / "plugins"
        plugins.mkdir(parents=True)
        checkout = upstream_fixture.create(plugins)
        checkout.parent.rename(plugins / "marketplaces")
        cache = plugins / "cache"
        cache.mkdir()
        (cache / "SKILL.md").write_text("Cached version")
        installed = cache / "market/tool/1"
        for version in (installed, installed.parent / "2"):
            version.mkdir(parents=True)
            (version / "SKILL.md").write_text("Plugin")
        (plugins / "installed_plugins.json").write_text(json.dumps({
            "plugins": {"tool@market": [{"installPath": str(installed)}]}}))
        data = api("sources", self.token, [{"path": str(plugins), "kind": "Skills"}])
        plugin = next(row for row in data["sources"] if row["source"]["path"] == str(plugins))
        versions = {item["installation"]["version"]: item["installation"]["kind"] for item in plugin["files"]
                    if item["installation"]["version"]}
        self.assertEqual(versions, {"1": "Marketplace managed", "2": "Inactive cache"})
        scope = api("upstream", self.token, [])
        self.assertTrue(any(row["state"] == "Ready" and "Claude marketplace" in row["agents"]
                            for row in scope["reviews"]))
        self.assertFalse(any(row["path"] == str(cache) for row in scope["reviews"]))
        api("forget", self.token, {"path": str(plugins)})

    def test_phase7_inventory(self):
        root = self.home / "AppData/Local/hermes"
        default = root / "skills"
        profile = root / "profiles/mnemion/skills"
        project = self.home / "project7"
        local = project / ".agents/skills"
        cache = self.home / ".codex/plugins/cache"
        for skill in (default / "category/example", profile / "example", local / "example",
                      cache / "market/tool/1/skills/example", cache / "market/tool/2/skills/example"):
            skill.mkdir(parents=True)
            (skill / "SKILL.md").write_text("fixture")
        (project / ".git").mkdir()
        (project / ".git/HEAD").write_text("ref: refs/heads/main")
        (default / ".bundled_manifest").write_text("example:abc")
        (profile.parent / "SOUL.md").write_text("fixture")
        suggestions = {Path(row["path"]): row["agent"] for row in api("session")["suggestions"]}
        self.assertEqual(suggestions.get(default), "Hermes Default")
        self.assertEqual(suggestions.get(profile), "Hermes mnemion")
        self.assertEqual(suggestions.get(profile.parent / "SOUL.md"), "Hermes mnemion")
        self.assertNotIn(self.home / ".hermes/skills", suggestions)
        paths = [default, profile, local, cache]
        result = api("sources", self.token, [{"path": str(path), "kind": "Skills"} for path in paths])
        rows = {Path(row["source"]["path"]): row for row in result["sources"]}
        def info(path):
            return rows[path]["files"][0]["installation"]
        self.assertEqual(info(default)["kind"], "Bundled")
        self.assertEqual(info(profile)["kind"], "Unknown origin")
        self.assertEqual(info(local)["repository"], str(project))
        self.assertEqual({f["installation"]["version"] for f in rows[cache]["files"]}, {"1", "2"})
        self.assertTrue(all(f["installation"]["kind"] == "Unverified cache" for f in rows[cache]["files"]))
        (self.home / ".codex/config.toml").write_text('[plugins."tool@market"]\nenabled = true\n')
        store = self.home / "TAXIS/workspace.json"
        saved = json.loads(store.read_text(encoding="utf-8"))
        for row in saved["Sources"]:
            if row["Source"]["Path"] == str(default):
                row["Source"]["Agent"] = "skills"
                row["Files"][0].pop("Installation")
        legacy = self.home / ".hermes/skills"
        saved["Sources"].append({"Source": {"Path": str(legacy), "Kind": 0, "Agent": "Hermes"},
                                 "Files": [], "Success": None, "Issue": "Could not read source",
                                 "SkippedLinks": 0, "Attempt": saved["Sources"][0]["Attempt"]})
        store.write_text(json.dumps(saved), encoding="utf-8")
        refreshed = api("scan", self.token, {})
        after = {Path(row["source"]["path"]): row for row in refreshed["sources"]}
        self.assertTrue(after[legacy]["optionalMissing"])
        self.assertIsNone(after[legacy]["issue"])
        self.assertEqual(after[default], rows[default] | {"attempt": after[default]["attempt"], "success": after[default]["success"]})
        self.assertEqual(refreshed["history"][-len(result["history"]):], result["history"])
        self.assertTrue(all(f["installation"]["kind"] == "Configured cache" for f in after[cache]["files"]))
        api("forget", self.token, {"path": str(legacy)})
        for path in paths:
            api("forget", self.token, {"path": str(path)})

    def test_states(self):
        rows = self.report["reviews"]
        self.assertEqual(len(rows), len(CASES))
        self.assertEqual({row["name"] for row in rows}, set(CASES))
        for row in rows:
            with self.subTest(name=row["name"]):
                state, label = CASES[row["name"]]
                self.assertEqual(row["state"], state)
                block = self.html.split(f'data-state="{state}"')[1].split("</details>")[0]
                self.assertIn(f'<b>{row["name"]}</b>', block)
                self.assertIn(f"<em>{label}</em>", block)

    def test_evidence(self):
        self.assertIn("hooks/hooks.json:1", self.html)
        self.assertIn("[truncated]", self.html)
        self.assertIn("Remote unavailable", self.html)
        self.assertIn("Counts are partial", self.html)
        self.assertIn('"command"', unescape(self.html))


def bundle_hash(folder):
    """The fingerprint Hermes records in .bundled_manifest."""
    digest = md5()
    for path in sorted(folder.rglob("*")):
        if path.is_file():
            digest.update(str(path.relative_to(folder)).encode() + path.read_bytes())
    return digest.hexdigest()


class ArtifactTests(Host):
    def fetch(self, source, repo):
        report = api("upstream", self.token, [{"path": str(repo), "remote": str(source)}])
        return next(row for row in report["reviews"] if row["path"] == str(repo))

    def prepare(self, name, before, after, entries=()):
        source, repo = upstream_fixture.history(self.home, name, before, after, entries)
        api("sources", self.token, [{"path": str(repo.parent), "kind": "Skills"}])
        self.addCleanup(api, "forget", self.token, {"path": str(repo.parent)})
        return source, repo, self.fetch(source, repo)

    def pages(self, result, index):
        first = api("artifact", self.token, {"artifact": result["artifact"], "file": index})
        self.assertEqual(first["pages"], result["files"][index]["pages"])
        return [first] + [api("artifact", self.token, {"artifact": result["artifact"], "file": index, "page": page})
                          for page in range(1, first["pages"])]

    def test_patch_note_moves_and_permissions(self):
        header = b"---\nname: kit\nallowed-tools: Read\n---\n"
        before = {"old/kit/SKILL.md": header, "old/kit/run.py": b"pass\n", "old/kit/info.txt": b"Info\n",
                  "old/edit/SKILL.md": b"Edit\n", "old/edit/info.txt": b"Old\n",
                  "example/SKILL.md": b"Guide\n", "endings/SKILL.md": header.replace(b"\n", b"\r\n"),
                  "real/SKILL.md": header}
        after = {path: None for path in before if path.startswith("old/")}
        after.update({path.replace("old/", "new/"): before[path] for path in after})
        after.update({"new/edit/info.txt": b"New\n", "example/SKILL.md": b"Guide\n```yaml\nallowed-tools: Bash\n```\n",
                      "endings/SKILL.md": header, "real/SKILL.md": header.replace(b"Read", b"Write")})
        _, _, row = self.prepare("patch-notes", before, after)
        result = api("update", self.token, dict(approval=row["approval"], confirmed=True, flagsAcknowledged=True))
        skills = {skill["name"]: skill for skill in result["outcomes"][0]["notes"]["skills"]}
        for name, count in (("kit", 0), ("edit", 1)):
            with self.subTest(name=name):
                self.assertEqual(skills[name]["files"], count)
                self.assertEqual(skills[name]["paths"], [])
        interactive_browser(self.home, "permissions")

    def test_complete_pages(self):
        skill = "".join(f"Rule {number}\n" for number in range(1500)).encode()
        before = {"kit/SKILL.md": b"Start\n", "kit/endings.txt": b"one\ntwo\n", "kit/old.txt": b"Gone\n"}
        after = {"kit/SKILL.md": b"Start\n" + skill + b"curl example\n", "kit/endings.txt": b"one\r\ntwo\n",
                 "kit/tricky.md": "safe\rhidden \u202e text\n@@ -1 +900 @@\n-- a\n".encode(), "kit/wide.json": b"[" + b"9" * 250000 + b"]",
                 "kit/large.txt": b"0123456789abcdef\n" * 40000, "kit/caf\u00e9.md": b"Name\n"}
        source, repo, row = self.prepare("complete", before, after)
        result = row["repository"]
        self.assertEqual(row["state"], "Flagged")
        self.assertEqual(result["diffs"]["kit/SKILL.md"][-1], "[truncated]")
        self.assertIsNone(result["blocked"])
        expected = upstream_fixture.git(repo, "-c", "core.quotePath=false", "diff", "--no-renames", "--full-index", result["currentSha"], result["upstreamSha"])
        self.assertGreater(len(expected), 500000)
        patch = ""
        for index, file in enumerate(result["files"]):
            for page in self.pages(result, index):
                self.assertEqual((page["base"], page["target"], page["digest"]),
                                 (result["currentSha"], result["upstreamSha"], result["digest"]))
                self.assertLessEqual(len(page["rows"]), 400)
                self.assertLess(sum(len(item["text"]) for item in page["rows"]), 120000)
                for item in page["rows"]:
                    patch += ("" if item["continued"] or not patch else "\n") + item["text"]
        self.assertEqual((patch + "\n").encode(), expected)
        paths = [file["path"] for file in result["files"]]
        flag = next(flag for flag in result["flags"] if flag["file"] == "kit/SKILL.md" and flag["pattern"] == "curl")
        target = api("artifact", self.token, {"artifact": result["artifact"], "file": paths.index("kit/SKILL.md"), "line": flag["line"]})
        self.assertGreater(target["page"], 0)
        self.assertIn({"text": "+curl example", "line": flag["line"], "change": "Added", "continued": False}, target["rows"])
        for change in ({"file": 99}, {"file": -1}, {"page": 99}, {"page": -1}, {"line": 99999999},
                       {"artifact": "00000000-0000-0000-0000-000000000000"}):
            with self.subTest(change=change):
                self.refused("artifact", {"artifact": result["artifact"], "file": 0} | change)
        self.assertNotIn("Rule 7", (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8"))
        newer = self.fetch(source, repo)
        self.refused("artifact", {"artifact": result["artifact"], "file": 0})
        self.refused("update", dict(approval=row["approval"], confirmed=True, flagsAcknowledged=True))
        applied = api("update", self.token, dict(approval=newer["approval"], confirmed=True, flagsAcknowledged=True))
        self.assertEqual(applied["outcomes"][0]["action"], "Updated and verified")
        self.assertEqual(upstream_fixture.git(repo, "rev-parse", "HEAD"), upstream_fixture.git(source, "rev-parse", "HEAD"))
        self.refused("artifact", {"artifact": newer["repository"]["artifact"], "file": 0})

    def test_incomplete_content(self):
        commit = "1" * 40
        cases = {"binary": ({"logo.png": b"\x89PNG\x00\x01"}, (), "Binary"),
                 "encoding": ({"legacy.txt": "caf\u00e9\n".encode("latin-1")}, (), "Encoding"),
                 "submodule": ({}, ((160000, commit, "vendor"),), "Submodule")}
        for name, (files, entries, kind) in cases.items():
            with self.subTest(name=name):
                source, repo, row = self.prepare(name, {"kit/SKILL.md": b"Start\n"}, {"kit/SKILL.md": b"Next\n"} | files, entries)
                result = row["repository"]
                self.assertIsNone(row["approval"])
                self.assertIn("manually", result["blocked"])
                self.assertFalse(result["completeEvidence"])
                scan = api("workspace", self.token)["history"][0]["scan"]
                self.assertEqual((scan["status"], scan["completeEvidence"]), ("Partial", False))
                self.assertEqual({file["path"]: file["kind"] for file in result["files"]}["kit/SKILL.md"], "Text")
                self.assertIn(kind, [file["kind"] for file in result["files"]])
                index = [file["path"] for file in result["files"]].index("kit/SKILL.md")
                self.assertIn("+Next", [item["text"] for item in self.pages(result, index)[0]["rows"]])

    def test_grouped_evidence_and_impact(self):
        def skill(description, body="Steps\n", extra=""):
            return f"---\nname: kit\ndescription: {description}\n{extra}---\n{body}".encode()
        same = skill("Stays the same")
        before = {"skills/trigger/SKILL.md": skill(">\n  Use for\n  small jobs"), "skills/body/SKILL.md": same,
                  "skills/still/SKILL.md": same, "skills/moved/SKILL.md": same, "skills/gone/SKILL.md": same,
                  "skills/swapped/SKILL.md": skill("Old place"), "hooks/hooks.json": b"{}\n"}
        after = {"skills/trigger/SKILL.md": skill(">\n  Use for\n  every job", extra="allowed-tools: Bash\n"),
                 "skills/body/SKILL.md": skill("Stays the same", "New steps\n"), "skills/body/run.py": b"import os\nprint(os.environ)\ncurl_token = 1\n",
                 "skills/moved/SKILL.md": None, "plugins/moved/SKILL.md": same, "skills/gone/SKILL.md": None,
                 "skills/swapped/SKILL.md": None, "plugins/swapped/SKILL.md": skill("New place"),
                 "skills/fresh/SKILL.md": skill("Brand new"), "hooks/hooks.json": b'{"hooks": {"Stop": "curl https://example.invalid"}}\n',
                 "src/shared.py": b"eval('1')\n", "docs/guide.md": b"https://example.invalid\n"}
        source, repo, row = self.prepare("impact", before, after)
        result = row["repository"]
        self.assertIsNone(result["blocked"])
        self.assertIsNotNone(row["approval"])
        found = set()
        for group in result["groups"]:
            for file in group["files"]:
                self.assertEqual(result["files"][file["file"]]["path"], file["path"])
                found |= {(file["path"], line) for line in file["lines"]} | ({(file["path"], None)} if file["whole"] else set())
        self.assertEqual(found, {(flag["file"], flag["line"]) for flag in result["flags"]})
        areas = [group["area"] for group in result["groups"]]
        self.assertEqual(areas, sorted(areas, key=["Automatic", "Installed", "New", "Other", "Reference"].index))
        pairs = {(group["area"], group["category"]) for group in result["groups"]}
        self.assertLessEqual({("Automatic", "Hooks"), ("Automatic", "Downloads"), ("Installed", "Environment"), ("Installed", "Credentials"),
                              ("Installed", "Permissions"), ("Other", "Execution"), ("Reference", "Addresses")}, pairs)
        impact = {item["folder"]: item for item in result["impact"]["skills"]}
        self.assertEqual({folder: item["change"] for folder, item in impact.items()},
                         {"skills/trigger": "Changed", "skills/body": "Changed", "skills/still": "Unchanged", "skills/moved": "Moved",
                          "skills/gone": "Removed", "skills/swapped": "Removed", "skills/fresh": "Added", "plugins/swapped": "Added"})
        self.assertEqual(impact["skills/trigger"]["fields"], [
            {"name": "description", "before": "Use for small jobs", "after": "Use for every job"},
            {"name": "allowed-tools", "before": None, "after": "Bash"}])
        self.assertFalse(impact["skills/trigger"]["instructions"])
        self.assertEqual((impact["skills/body"]["fields"], impact["skills/body"]["instructions"], impact["skills/body"]["files"],
                          impact["skills/body"]["scripts"], impact["skills/body"]["flagged"]), ([], True, 2, 1, 2))
        self.assertEqual(impact["skills/moved"]["matches"], ["plugins/moved"])
        self.assertEqual((impact["skills/swapped"]["matches"], impact["skills/swapped"]["fields"]),
                         (["plugins/swapped"], [{"name": "description", "before": "Old place", "after": "New place"}]))
        self.assertEqual(impact["skills/gone"]["matches"], [])
        self.assertTrue(impact["skills/still"]["tracked"])
        self.assertFalse(impact["skills/fresh"]["tracked"])
        self.assertEqual(result["impact"]["shared"], 3)
        self.refused("update", dict(approval=row["approval"], confirmed=True, flagsAcknowledged=False))
        self.assertNotIn("every job", (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8"))

    def test_moves_and_shared_references(self):
        before = {"old/kit/SKILL.md": b"---\nname: kit\nallowed-tools: Read\n---\nUse old steps\n",
                  "old/kit/run.py": b"print(1)\n", "old/kit/stable.py": b"pass\n",
                  "old/amb/SKILL.md": b"---\nname: amb\n---\nOld\n",
                  "stay/SKILL.md": b"See [helper](../lib/tools.py) and config.json\n",
                  "stay/src/use.py": b"load('../../lib/removed.py')\n",
                  "lib/removed.py": b"pass\n", "lib/tools.py": b"pass\n", "config.json": b"{}\n"}
        after = {"old/kit/SKILL.md": None, "old/kit/run.py": None, "old/kit/stable.py": None,
                 "new/kit/SKILL.md": b"---\nname: kit\nallowed-tools: Write\n---\nUse new steps\n",
                 "new/kit/run.py": b"eval('1')\n", "new/kit/stable.py": b"pass\n",
                 "old/amb/SKILL.md": None, "a/amb/SKILL.md": b"One\n", "b/amb/SKILL.md": b"Two\n",
                 "lib/removed.py": None, "lib/tools.py": b"print(42)\n", "config.json": b"{ }\n",
                 "lib/unused.py": b"pass\n"}
        _, _, row = self.prepare("references", before, after)
        repo = row["repository"]
        impact = repo["impact"]
        skills = {s["folder"]: s for s in impact["skills"]}
        moved = skills["old/kit"]
        self.assertEqual((moved["change"], moved["matches"], moved["files"], moved["scripts"]),
                         ("ProbableMove", ["new/kit"], 2, 1))
        self.assertTrue(moved["instructions"])
        self.assertEqual(moved["fields"], [{"name": "allowed-tools", "before": "Read", "after": "Write"}])
        self.assertEqual(moved["flagged"], 2)
        self.assertEqual({(flag["file"], flag["line"]) for flag in repo["flags"] if flag["file"].startswith("new/kit/")},
                         {("new/kit/SKILL.md", 3), ("new/kit/run.py", 1)})
        self.assertNotIn("new/kit", skills)
        self.assertEqual(skills["old/amb"]["change"], "Removed")
        self.assertEqual(skills["old/amb"]["matches"], ["a/amb", "b/amb"])
        self.assertEqual(skills["stay"]["change"], "Unchanged")
        paths = [file["path"] for file in repo["files"]]
        self.assertEqual({paths[i] for i in skills["stay"]["references"]}, {"lib/tools.py", "config.json", "lib/removed.py"})
        self.assertEqual([paths[i] for i in impact["untraced"]], ["lib/unused.py"])
        self.assertFalse(impact["partial"])
        self.assertEqual(sum(file["count"] for group in repo["groups"] for file in group["files"]), len(repo["flags"]))
        self.assertNotIn("lib/unused.py", (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8"))

    def test_blocked_checkout_stays_readable(self):
        source, repo, row = self.prepare("dirty", {"kit/SKILL.md": b"Start\n", "hooks/run.py": b"print(1)\nprint(2)\n"},
                                         {"kit/SKILL.md": b"Next\n", "hooks/run.py": b"print(1)\n"})
        flag, = row["repository"]["flags"]
        self.assertIsNone(flag["line"])
        self.assertIsNotNone(row["approval"])
        (repo / "kit/SKILL.md").write_bytes(b"Local\n")
        row = self.fetch(source, repo)
        self.assertIsNone(row["approval"])
        self.assertIn("local changes", row["repository"]["blocked"])
        self.assertIn("+Next", [item["text"] for item in self.pages(row["repository"], 1)[0]["rows"]])


class ResolutionTests(Host):
    def skill(self, folder, text="Initial\n", **extra):
        folder.mkdir(parents=True, exist_ok=True)
        for name, value in ({"SKILL.md": text} | extra).items():
            (folder / name).write_bytes(value.encode())
        return folder / "SKILL.md"

    def track(self, *roots):
        return self.files(api("sources", self.token, [{"path": str(root), "kind": "Skills"} for root in roots]))

    def files(self, data):
        return {Path(file["seen"]["path"]): file for row in data["sources"] for file in row["files"]}

    def remote(self, name, files):
        remote = self.home / name
        upstream_fixture.git(self.home, "init", "--bare", "--initial-branch=main", str(remote))
        upstream_fixture.git(remote, "fast-import", "--quiet", data=upstream_fixture.revision("First", files).encode())
        return remote

    def advance(self, remote, files):
        data = upstream_fixture.revision("Next", files).replace("\nM 100644", "\nfrom refs/heads/main^0\nM 100644", 1)
        upstream_fixture.git(remote, "fast-import", "--quiet", data=data.encode())

    def test_lock_and_comparison(self):
        remote = self.remote("lock.git", {f"skills/{name}/SKILL.md": "Initial\n" for name in ("locked", "edited")})
        root = self.home / ".claude/skills"
        locked, plain = self.skill(root / "locked"), self.skill(root / "plain")
        edited = self.skill(root / "edited", "Local edit\n")
        tree = upstream_fixture.git(remote, "rev-parse", "main:skills/locked").decode().strip()
        lock = self.home / ".agents/.skill-lock.json"
        lock.parent.mkdir(exist_ok=True)
        lock.write_text(json.dumps({"version": 3, "skills": {name: {
            "source": "sample", "sourceType": "git", "sourceUrl": str(remote), "skillPath": f"skills/{name}/SKILL.md",
            "skillFolderHash": tree} for name in ("locked", "edited")}}))
        before = {path: path.read_bytes() for path in root.rglob("*") if path.is_file()}
        files = self.track(root)
        mapping = files[locked]["mapping"]
        self.assertEqual((mapping["state"], mapping["method"], mapping["relativePath"], mapping["fingerprint"]),
                         ("Verified", "Skill lock", "skills/locked", tree))
        self.assertEqual(files[edited]["mapping"]["state"], "Candidate")
        self.assertEqual(files[plain]["mapping"]["state"], "Unknown")
        self.assertIsNone(files[locked]["compared"])

        def compare(*paths):
            return self.files(api("compare", self.token, [{"path": str(path), "remote": str(remote)} for path in paths]))
        self.refused("compare", [{"path": str(plain), "remote": str(remote)}])
        self.refused("compare", [{"path": str(locked), "remote": "https://example.invalid/other"}])
        self.refused("compare", [])
        result = compare(locked, edited)
        self.assertEqual(result[locked]["compared"]["outcome"], "Matches upstream")
        self.assertEqual(result[edited]["compared"]["outcome"], "Local copy changed · upstream unchanged")
        self.assertEqual(result[edited]["compared"]["files"], ["SKILL.md"])
        self.advance(remote, {"skills/locked/SKILL.md": "Newer\n"})
        success = compare(locked)[locked]["compared"]
        self.assertEqual(success["outcome"], "Upstream changed since install")
        lock.write_text("{")
        failed = self.files(api("scan", self.token, {}))[locked]
        self.assertEqual(failed["mapping"]["state"], "Failed")
        self.assertEqual(failed["mapping"]["relativePath"], "skills/locked")
        self.assertEqual(failed["compared"], success)
        remote.rename(self.home / "offline.git")
        offline = compare(locked)[locked]["compared"]
        self.assertTrue(offline["issue"])
        self.assertEqual(offline["success"], success["success"])
        self.assertEqual(offline["outcome"], success["outcome"])
        self.assertEqual(before, {path: path.read_bytes() for path in root.rglob("*") if path.is_file()})
        scope = api("upstream", self.token, [])
        self.assertFalse(any(row["repository"] for row in scope["reviews"]))
        saved = (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8")
        self.assertNotIn("Local edit", saved)
        api("forget", self.token, {"path": str(root)})

    def test_bundles_and_profiles(self):
        hermes = self.home / "AppData/Local/hermes"
        default, profile = hermes / "skills", hermes / "profiles/mnemion/skills"
        same = self.skill(default / "media/example", helper="print(1)\n", **{"Zeta.txt": "z", "alpha.txt": "a"})
        ambiguous = self.skill(default / "other/example", "Unrelated\n")
        changed = self.skill(profile / "media/example", "Edited\n")
        twin, copied = self.skill(hermes / "hermes-agent/optional-skills/extra", "Extra\n"), self.skill(default / "extra", "Extra\n")
        name_only = self.skill(profile / "extra", "Unrelated\n")
        agent = hermes / "hermes-agent"
        git = upstream_fixture.git
        git(agent, "init", "--initial-branch=main")
        git(agent, "remote", "add", "origin", "git@github.com:sample/agent.git")
        git(agent, "add", ".")
        git(agent, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "First")
        for root in (default, profile):
            (root / ".bundled_manifest").write_text(f"example:{bundle_hash(same.parent)}\n")
        files = self.track(default, profile)
        states = {path: files[path]["mapping"]["state"] for path in (same, ambiguous, changed, copied, name_only)}
        self.assertEqual(states, {same: "Verified", ambiguous: "Candidate", changed: "Candidate",
                                  copied: "Candidate", name_only: "Unknown"})
        self.assertEqual(files[copied]["mapping"]["repository"], "https://github.com/sample/agent")
        self.assertEqual(files[copied]["mapping"]["relativePath"], "optional-skills/extra")
        self.assertIsNone(files[name_only]["mapping"]["repository"])
        store = self.home / "TAXIS/workspace.json"
        saved = json.loads(store.read_text(encoding="utf-8"))
        for row in saved["Sources"]:
            for file in row["Files"]:
                for field in ("Origin", "Link", "Compared", "Mapping"):
                    file.pop(field)
        store.write_text(json.dumps(saved), encoding="utf-8")
        self.assertIsNone(self.files(api("workspace", self.token))[same]["mapping"])
        self.assertEqual(self.files(api("scan", self.token, {})), files)
        for root in (default, profile):
            api("forget", self.token, {"path": str(root)})

    def test_plugin_records(self):
        git = upstream_fixture.git
        plugins = self.home / ".claude/plugins"
        remote = self.remote("plugin.git", {"tools/kit/skills/build/SKILL.md": "Initial\n", "tools/kit/skills/test/SKILL.md": "Initial\n",
            ".claude-plugin/marketplace.json": json.dumps({"plugins": [{"name": "kit", "source": "./tools/kit"}]})})
        checkout = plugins / "marketplaces/market"
        checkout.parent.mkdir(parents=True)
        git(self.home, "clone", str(remote), str(checkout))
        commit = git(checkout, "rev-parse", "HEAD").decode().strip()
        git(checkout, "remote", "set-url", "origin", "https://secret@example.invalid/market")
        build, test, old, other = (self.skill(plugins / "cache" / path) for path in (
            "market/kit/1/skills/build", "market/kit/1/skills/test", "market/kit/0/skills/build", "snapshot/solo/1/skills/run"))
        test.write_text("Edited")
        official = self.skill(plugins / "marketplaces/snapshot/plugins/solo/skills/run")
        (plugins / "installed_plugins.json").write_text(json.dumps({"plugins": {
            "kit@market": [{"installPath": str(build.parents[2]), "gitCommitSha": commit}],
            "solo@snapshot": [{"installPath": str(other.parents[2])}]}}))
        (plugins / "known_marketplaces.json").write_text(json.dumps({
            name: {"source": {"source": "github", "repo": "sample/" + name}} for name in ("market", "snapshot")}))
        files = self.track(plugins)
        mapping = files[build]["mapping"]
        self.assertEqual((mapping["state"], mapping["revision"], mapping["repository"], mapping["relativePath"]),
                         ("Verified", commit, "https://github.com/sample/market", "tools/kit/skills/build"))
        self.assertEqual({path: files[path]["mapping"]["state"] for path in (test, old, other, official)},
                         {test: "Candidate", old: "Unknown", other: "Candidate", official: "Candidate"})
        source = files[checkout / "tools/kit/skills/build/SKILL.md"]["mapping"]
        self.assertEqual((source["state"], source["repository"], source["revision"]), ("Candidate", None, commit))
        self.assertNotIn("secret", (self.home / "TAXIS/workspace.json").read_text(encoding="utf-8"))
        self.refused("link", {"path": str(checkout / "tools/kit/skills/build/SKILL.md"),
                              "repository": "https://github.com/sample/other", "relativePath": "."})
        api("forget", self.token, {"path": str(plugins)})

    def test_linked_update_restore_and_stale_review(self):
        upstream = {"skills/copy/SKILL.md": "Initial\n", "skills/copy/run.py": "print(1)\n",
                    "skills/sibling/SKILL.md": "Sibling\n"}
        remote = self.remote("linked-update.git", upstream)
        root = self.home / "linked-updates"
        copy = self.skill(root / "copy", **{"run.py": "print(1)\n"})
        duplicate = self.skill(root / "other/copy", **{"run.py": "print(1)\n"})
        unrelated = self.skill(root / "third")
        first = self.track(root)[copy]
        path = str(copy)
        link = dict(path=path, repository=str(remote), relativePath="skills/copy")
        api("link", self.token, link)

        def check():
            return self.files(api("linked/check", self.token, [path]))[copy]["linkedCheck"]

        def preview():
            return api("linked/preview", self.token, {"path": path})

        def approve(review):
            return dict(approval=review["approval"], confirmed=True, flagsAcknowledged=True)

        self.assertEqual(check()["status"], "Matches upstream")
        script = copy.with_name("run.py")
        script.write_bytes(b"local\n")
        self.assertEqual(check()["localChanges"], ["run.py"])
        script.write_bytes(b"print(1)\n")
        self.advance(remote, upstream | {"skills/copy/run.py": "print(2)\n"} |
                     {f"skills/copy/.asset{index}": str(index) for index in range(22)})
        self.assertEqual(check()["changed"], 23)
        reviewed = preview()
        self.assertEqual(len(reviewed["files"]), 23)
        self.assertEqual(script.read_bytes(), b"print(1)\n")
        script.write_bytes(b"after preview\n")
        failed = api("linked/apply", self.token, approve(reviewed))
        self.assertIn("failed", failed["outcomes"][0]["action"])
        self.assertIsNone(failed["outcomes"][0]["notes"])
        self.assertEqual(script.read_bytes(), b"after preview\n")
        self.refused("linked/apply", approve(reviewed))
        script.write_bytes(b"print(1)\n")
        self.assertEqual(check()["status"], "Update available")
        stale = preview()
        self.advance(remote, upstream | {"skills/copy/run.py": "print(3)\n"})
        self.assertIn("failed", api("linked/apply", self.token, approve(stale))["outcomes"][0]["action"])
        check()
        approved = preview()
        api("link", self.token, link | {"relativePath": "."})
        self.refused("linked/apply", approve(approved))
        self.assertIn("exactly one skill", check()["issue"])
        api("link", self.token, link)
        self.assertEqual(check()["status"], "Differences found")
        reviewed = preview()
        self.assertTrue(reviewed["replacement"])
        result = api("linked/apply", self.token, approve(reviewed))
        backup = result["outcomes"][0]["linkedBackup"]
        note = result["outcomes"][0]["notes"]["skills"][0]
        self.assertEqual((note["name"], note["files"], note["added"]), ("copy", 23, []))
        self.assertIn("run.py", note["paths"])
        self.assertEqual(len(note["paths"]), 10)
        self.assertEqual(script.read_bytes(), b"print(3)\n")
        self.assertEqual(duplicate.with_name("run.py").read_bytes(), b"print(1)\n")
        self.assertEqual(unrelated.read_bytes(), b"Initial\n")
        self.assertFalse((root / "sibling").exists())
        self.assertEqual(self.files(result["workspace"])[copy]["reviewed"], first["reviewed"])
        restore = {"backup": backup["id"]}
        script.write_bytes(b"after update\n")
        self.assertIsNone(api("linked/preview", self.token, restore)["approval"])
        script.write_bytes(b"print(3)\n")
        restored = api("linked/apply", self.token, approve(api("linked/preview", self.token, restore)))
        self.assertIsNone(restored["outcomes"][0]["notes"])
        self.assertEqual(script.read_bytes(), b"print(1)\n")
        success = check()["success"]
        remote.rename(self.home / "linked-offline.git")
        failed_check = check()
        self.assertTrue(failed_check["issue"])
        self.assertEqual(failed_check["success"], success)
        api("forget", self.token, {"path": str(root)})

    def test_linked_root_replacement(self):
        remote = self.remote("linked-root.git", {"SKILL.md": "Initial\n", ".data": "Hidden\n"})
        root = self.home / "linked-root"
        copy = self.skill(root / "root", **{"local.txt": "Local only\n"})
        self.track(root)
        path = str(copy)
        api("link", self.token, dict(path=path, repository=str(remote), relativePath="."))
        api("linked/check", self.token, [path])
        review = api("linked/preview", self.token, {"path": path})
        self.assertEqual([file["path"] for file in review["files"]], [".data", "local.txt"])
        self.assertTrue(copy.with_name("local.txt").exists())
        api("linked/apply", self.token, dict(approval=review["approval"], confirmed=True, flagsAcknowledged=True))
        self.assertEqual(copy.with_name(".data").read_bytes(), b"Hidden\n")
        self.assertFalse(copy.with_name("local.txt").exists())
        api("forget", self.token, {"path": str(root)})

    def test_linked_restart_recovery(self):
        remote = self.remote("linked-recovery.git", {"SKILL.md": "Updated\n"})
        root = self.home / "recovery"
        copy = self.skill(root / "one")
        self.track(root)
        path = str(copy)
        api("link", self.token, dict(path=path, repository=str(remote), relativePath="."))
        api("linked/check", self.token, [path])
        review = api("linked/preview", self.token, {"path": path})
        self.host.terminate()
        self.host.wait(timeout=5)
        store = self.home / "TAXIS/workspace.json"
        data = json.loads(store.read_text(encoding="utf-8"))
        directory = self.home / (".taxis-linked-" + review["approval"].replace("-", ""))
        directory.mkdir()
        before = local_folder(copy.parent)
        copy.parent.rename(directory / "original")
        data["PendingLinked"] = dict(Id=review["approval"], Path=path, Link=dict(Repository=str(remote), RelativePath="."),
                                     Directory=str(directory), Commit=review["commit"], Tree=review["tree"],
                                     Local=manifest(before), Proposed=manifest({"SKILL.md": b"Updated\n"}),
                                     PriorBaseline=None, Restore=False)
        store.write_text(json.dumps(data), encoding="utf-8")
        self.start()
        deadline = time.monotonic() + 10
        while api("workspace", self.token)["pendingLinked"] is not None and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertEqual(copy.read_bytes(), b"Initial\n")
        self.assertIsNone(api("workspace", self.token)["pendingLinked"])
        self.assertIn("Application stopped", api("workspace", self.token)["history"][0]["action"])
        api("forget", self.token, {"path": str(root)})

    def test_linked_protection_and_invalid_tree(self):
        root = self.home / ".codex/skills"
        protected = self.skill(root / ".system/safety")
        regular = self.skill(root / "regular")
        remote = self.home / "linked-invalid.git"
        upstream_fixture.git(self.home, "init", "--bare", "--initial-branch=main", str(remote))
        data = upstream_fixture.revision("Invalid", {"SKILL.md": "New\n", "asset": "../other"})
        upstream_fixture.git(remote, "fast-import", "--quiet", data=data.replace("100644 inline asset", "120000 inline asset").encode())
        self.track(root)
        for skill in (protected, regular):
            api("link", self.token, dict(path=str(skill), repository=str(remote), relativePath="."))
        result = self.files(api("linked/check", self.token, [str(protected), str(regular)]))
        self.assertIn("protected", result[protected]["linkedCheck"]["issue"])
        self.assertIn("Unsupported Git entry", result[regular]["linkedCheck"]["issue"])
        self.assertEqual(regular.read_bytes(), b"Initial\n")
        api("forget", self.token, {"path": str(root)})

    def test_manual_links(self):
        remote = self.remote("manual.git", {"kit/copy/SKILL.md": "Initial\n", "kit/copy/notes.txt": "More\n"})
        root = self.home / "copies"
        copy = self.skill(root / "copy")
        (copy.parent / "extra.txt").write_text("Local")
        first = self.track(root)[copy]
        self.assertEqual(first["mapping"]["state"], "Unknown")
        link = {"path": str(copy), "repository": str(remote), "relativePath": "kit/copy"}
        for change in ({"repository": "http://example.invalid/x"}, {"repository": "https://user:pass@example.invalid/x"},
                       {"repository": "file:///C:/x"}, {"repository": "https://example.invalid/x?token=1"}, {"relativePath": "../x"},
                       {"relativePath": "/x"}, {"relativePath": "C:/x"}, {"relativePath": "a\\b"}, {"path": str(self.home / "SKILL.md")}):
            with self.subTest(change=change):
                self.refused("link", link | change)
        linked = self.files(api("link", self.token, link))[copy]
        self.assertEqual((linked["mapping"]["state"], linked["mapping"]["method"]), ("Candidate", "Manual link"))
        self.assertEqual((linked["revision"], linked["reviewed"]), (first["revision"], first["reviewed"]))
        selected = [{"path": str(copy), "remote": str(remote)}]
        compared = self.files(api("compare", self.token, selected))[copy]["compared"]
        self.assertEqual((compared["outcome"], compared["files"]), ("Differs from upstream", ["extra.txt", "notes.txt"]))
        copy.write_text("Changed")
        unscanned = self.files(api("compare", self.token, selected))[copy]["compared"]
        self.assertIn("since the last scan", unscanned["issue"])
        recent = api("workspace", self.token)["history"][:2]
        self.assertEqual([(entry["scan"]["kind"], entry["scan"]["status"]) for entry in recent],
                         [("Comparison", "Failed"), ("Comparison", "Complete")])
        self.assertEqual(unscanned["success"], compared["success"])
        stale = self.files(api("scan", self.token, {}))[copy]
        self.assertTrue(stale["pending"])
        self.assertEqual(stale["link"], linked["link"])
        self.assertNotEqual(stale["compared"]["hash"], stale["seen"]["hash"])
        moved = self.files(api("link", self.token, link | {"relativePath": "kit/moved"}))[copy]
        self.assertIsNone(moved["compared"])
        missing = self.files(api("compare", self.token, selected))[copy]["compared"]
        self.assertIn("no longer", missing["issue"])
        self.assertIsNone(missing["success"])
        self.assertIsNone(api("upstream", self.token, [])["reviews"][0]["approval"])
        removed = self.files(api("link", self.token, {"path": str(copy)}))[copy]
        self.assertEqual((removed["mapping"]["state"], removed["link"], removed["compared"]), ("Unknown", None, None))
        self.refused("compare", selected)
        shutil.rmtree(copy.parent)
        self.assertIsNone(self.files(api("scan", self.token, {}))[copy]["seen"]["hash"])
        self.refused("link", link)
        api("forget", self.token, {"path": str(root)})


class OverviewTests(Host):
    def test_overview_navigation_and_review(self):
        codex = self.home / ".codex/skills"
        claude = self.home / ".claude/skills"
        cache = self.home / ".codex/plugins/cache"
        failed_root = self.home / ".hermes/skills"
        failed_root.mkdir(parents=True)
        long_skill = failed_root / ("long-skill-" + "instructions" * 7) / "SKILL.md"
        long_skill.parent.mkdir()
        long_skill.write_bytes(b"Last known Hermes instructions\n")
        instruction = self.home / "SOUL.md"
        instruction.write_bytes(b"Reviewed instructions\n")
        alpha, beta = claude / "alpha/SKILL.md", codex / "beta/SKILL.md"
        removed = codex / "removed/SKILL.md"
        for skill in (alpha, beta, removed, codex / "alpha/SKILL.md"):
            skill.parent.mkdir(parents=True, exist_ok=True)
            skill.write_bytes(b"Initial\n")
        original = upstream_fixture.cached_skill(cache, "replacement", "1.0", b"Old cache\n", folder="replacement")
        newer = cache / "fixture/replacement/2.0/skills/replacement/SKILL.md"
        ambiguous = cache / "fixture/another/1.0/skills/alpha/SKILL.md"
        remote, _ = upstream_fixture.history(self.home, "linked", {"SKILL.md": b"Initial\n"}, {"SKILL.md": b"Linked update\n"})
        first = upstream_fixture.git(remote, "rev-parse", "HEAD~1").decode().strip()
        latest = upstream_fixture.git(remote, "rev-parse", "HEAD").decode().strip()
        upstream_fixture.git(remote, "update-ref", "refs/heads/main", first, latest)
        checkouts = []
        for name in ("first-git", "failed-git", "unchecked-git"):
            source, checkout = upstream_fixture.history(
                self.home, name, {f"{name}/SKILL.md": b"Old\n"}, {f"{name}/SKILL.md": b"New\n"})
            if name == "failed-git":
                failed_remote = source
            checkouts.append(str(checkout.parent))
        config = dict(codex=codex, claude=claude, instruction=instruction, cache=cache, original=original, newer=newer,
                      ambiguous=ambiguous, alpha=alpha, beta=beta, removed=removed, failedRoot=failed_root,
                      linkedRemote=remote, firstCommit=first, nextCommit=latest, checkouts=checkouts, failedRemote=failed_remote)
        (self.home / "overview-fixture.json").write_text(json.dumps(config, default=str), encoding="utf-8")
        interactive_browser(self.home, "overview")


if __name__ == "__main__":
    parser = ArgumentParser(add_help=False)
    parser.add_argument("--build", type=Path, default=BUILD)
    options, tests = parser.parse_known_args()
    BUILD = options.build.resolve()
    unittest.main(argv=["verify.py", *tests])
