import assert from "node:assert/strict";
import { skillGuide } from "../src/skillGuide.ts";

const modes = skillGuide([
  "---", "description: >-", "  Keep code", "  simple. Extra detail.", "license: MIT", "---",
  'Active until the user says "stop demo". Switch: `/demo lite|full`.',
  "| **lite** | Suggest changes. |", "| **full** | Apply changes. |",
].join("\r\n"));
assert.deepEqual(modes, {
  description: "Keep code simple.",
  commands: [["/demo lite", "Suggest changes."], ["/demo full", "Apply changes."], ["stop demo", "Return to normal mode."]],
});
assert.deepEqual(skillGuide('---\ndescription: "Read reports."\n---\nSee /tmp/reports.'), {
  description: "Read reports.", commands: [],
});
assert.deepEqual(skillGuide("# Reports\n\nCheck reports.\n\n| `/check` | Check all |\n/check\nRun `python check.py`"), {
  description: "Check reports.", commands: [["/check", "Check all"], ["python check.py", ""]],
});
assert.deepEqual(skillGuide([
  "Never run `bash cleanup.sh`.",
  "- Do not run `node delete.js`.",
  "- Run `node check.js` — Check files.",
].join("\n")).commands, [["node check.js", "Check files."]]);
assert.deepEqual(skillGuide(""), { description: "", commands: [] });
