## 2026-12-15 — Scanner coverage

**Context:** Building scanner fixtures for TAXIS.
**Mistake:** A missing skill directory cannot be inferred from an empty scanner report.
**Correct approach:** Record root existence separately since the installed scanner silently skips absent directories.
**Applies to:** Scanner integration

## 2026-12-15 — Windows preview encoding

**Context:** Comparing UTF-8 preview assets in the fixture test.
**Mistake:** Python's default Windows text encoding misread non-ASCII characters.
**Correct approach:** Decode browser output explicitly as UTF-8.
**Applies to:** Preview tests

## 2026-12-15 — Linked skills and coverage

**Context:** Scanning a skills root that includes a symbolic link.
**Mistake:** Treating every link as a fatal error would hide unrelated skills in the same root.
**Correct approach:** Skip links, flag partial coverage and retain prior results when a link hides a tracked path.
**Applies to:** Local inventory

## 2026-12-15 — Git alternate object paths on Windows

**Context:** Reading installed objects from a temporary Git directory.
**Mistake:** Windows added a carriage return to the object path. Disabling global config also made clean CRLF files look modified.
**Correct approach:** Use LF for the alternates file and carry over core.autocrlf during scanning, the final status check and fast-forward.
**Applies to:** Upstream scanner

## 2026-12-15 — Launching the published application

**Context:** Starting TAXIS from outside the project directory.
**Mistake:** The default content root followed the working directory and failed to locate Fixtures/scan.json.
**Correct approach:** Resolve resources from the executable directory, copy the frontend there and test startup from a disposable folder.
**Applies to:** Windows builds

## 2026-12-15 — Release debug metadata

**Context:** Checking the Windows archive before delivery.
**Mistake:** Incremental publishing reused a DLL with a local PDB path even though the PDB was excluded.
**Correct approach:** Publish with isolated intermediates, disabled symbols and a check for embedded profile paths.
**Applies to:** Windows packaging

## 2026-12-15 — Missing directory attributes

**Context:** Distinguishing absent optional Hermes locations from linked sources.
**Mistake:** DirectoryInfo.Attributes can return all bits set for a missing path, triggering the link check.
**Correct approach:** Use File.GetAttributes so missing paths raise a distinct exception before testing link flags.
**Applies to:** Local inventory

## 2026-12-15 — Git folder hashes on Windows

**Context:** Checking installed skills against `.skill-lock.json` folder hashes.
**Mistake:** Treating a hash mismatch as a local edit. Windows copies lose executable and symbolic link modes, which Git tree hashes include.
**Correct approach:** Treat a match as proof and a mismatch as a candidate. Compare file contents by blob hash to find real differences.
**Applies to:** Source resolution

## 2026-12-15 — Comparing files between scans

**Context:** Saving an upstream comparison against the last scanned hash.
**Mistake:** The file on disk can change after the scan, so the result would describe different content.
**Correct approach:** Check the current SKILL.md hash before comparing and ask for a new scan if it differs.
**Applies to:** Upstream comparison

## 2026-12-15 — Reading Git diffs on Windows

**Context:** Building complete review pages from `git diff`.
**Mistake:** Python text mode converts every carriage return to a newline, which hides line-ending changes and splits lines.
**Correct approach:** Capture bytes, decode strictly as UTF-8 and split on `\n` only. Match each section to `git diff --raw` so nothing is missed.
**Applies to:** Upstream scanner

## 2026-12-16 — Flags on moved skills

**Context:** Testing a skill moved with permission and script edits.
**Mistake:** Expected only the script to contribute a flagged line.
**Correct approach:** Check flagged locations across destination files, including added allowed-tools metadata in SKILL.md.
**Applies to:** Skill impact

## 2026-12-19 — Fixture and live ports

**Context:** Testing local reviews while the installed release was running.
**Mistake:** A sandboxed listener check showed no process even though the fixture failed to bind to the live port.
**Correct approach:** Use a fixture-only loopback port and verify that the test session belongs to its disposable home.
**Applies to:** Windows integration tests

## 2026-12-21 — Git update fixtures

**Context:** Testing patch notes for Git and linked updates.
**Mistake:** Used a multibyte dash in a character-counted fast-import payload and assumed omitted assets disappeared.
**Correct approach:** Use ASCII with upstream_fixture.revision or count encoded bytes. Incremental revisions retain paths until explicitly deleted.
**Applies to:** Upstream fixtures

## 2026-12-20 — Disposable skill homes inside a checkout

**Context:** Testing linked-copy ownership checks with the TAXIS fixture host.
**Mistake:** Checking ancestors beyond the fixture home treated disposable copies under `obj` as part of the TAXIS checkout.
**Correct approach:** Stop fixture-only checkout discovery at the configured fixture boundary and keep ancestor checks in production.
**Applies to:** Linked-copy updates

## 2026-12-20 — Unlinked skills with unknown origins

**Context:** Grouping skill copies by how they are managed.
**Mistake:** Treating every copy with `Classified: false` as unresolved would hide ordinary unlinked copies.
**Correct approach:** Use the installation and link records. A copy recorded as `Unknown origin` may still be eligible for linking.
**Applies to:** Overview and Upstream

## 2026-12-20 — Inspector keys

**Context:** Switching between skills in the details panel.
**Mistake:** Two sibling components keyed by the same revision left old loading text and commands visible.
**Correct approach:** Give each sibling a distinct key prefix and test switching to a skill without commands.
**Applies to:** Dashboard inspector

## 2026-12-20 — Fixture build lock

**Context:** Rebuilding while the integration suite ran.
**Mistake:** A process held Taxis.dll open even after the suite finished.
**Correct approach:** Use a separate build output when another process may be using the debug build.
**Applies to:** Windows integration tests
