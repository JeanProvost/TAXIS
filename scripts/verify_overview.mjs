import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const [base, home, profile, mode, width = "1440"] = process.argv.slice(2);
const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", [
  "--headless", "--disable-background-networking", "--no-first-run", "--hide-scrollbars",
  "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore" });

async function until(predicate, description) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await pause(40);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

let socket;
try {
  const port = await until(() => readFile(join(profile, "DevToolsActivePort"), "utf8")
    .then(value => value.split("\n")[0]?.trim()).catch(() => undefined), "Chrome");
  const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await new Promise((ready, fail) => {
    socket.addEventListener("open", ready, { once: true });
    socket.addEventListener("error", fail, { once: true });
  });
  let sequence = 0;
  const callbacks = new Map();
  const requests = [];
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
    const callback = callbacks.get(message.id);
    if (callback) {
      callbacks.delete(message.id);
      if (message.error) callback.reject(new Error(message.error.message));
      else callback.resolve(message.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    callbacks.set(++sequence, { resolve, reject });
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const text = (selector = "body") => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText`);
  const expectText = (expected, selector) => until(async () => (await text(selector))?.includes(expected), expected);
  const click = (label, selector = "button") => until(() => evaluate(`(() => {
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item =>
      item.getClientRects().length && !item.disabled && item.textContent.trim().startsWith(${JSON.stringify(label)}));
    if (!node) return false;
    node.click();
    return true;
  })()`), label);
  const fill = (selector, value) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set;
    setter.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const viewport = (width, height) => send("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  async function key(key, windowsVirtualKeyCode) {
    const text = key === "Enter" ? "\r" : undefined;
    const event = { key, code: key, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...event, text, unmodifiedText: text });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }
  async function screenshot(name) {
    const { cssContentSize } = await send("Page.getLayoutMetrics");
    const { data } = await send("Page.captureScreenshot", { captureBeyondViewport: true, clip: {
      x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1,
    } });
    await writeFile(resolve("obj", `overview-${name}.png`), Buffer.from(data, "base64"));
  }
  await send("Network.enable");
  await viewport(Number(width), 1000);
  const session = await fetch(base + "/api/session", { headers: { "X-Taxis": "start" } }).then(response => response.json());
  assert.equal(resolve(session.suggestions[0].path), resolve(home, ".codex", "skills"));
  async function api(path, body) {
    const response = await fetch(base + "/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "X-Taxis": session.session, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, `${path}: ${await response.clone().text()}`);
    return response.json();
  }
  const reload = async () => {
    const previous = await evaluate("performance.timeOrigin");
    await send("Page.navigate", { url: base + "/" });
    await until(async () => (await evaluate("performance.timeOrigin")) !== previous, "new page");
    await expectText("Overview", "h1");
  };
  await reload();
  if (mode === "permissions") {
    await click("History", "nav button");
    await click("Patch Notes", ".tabs button");
    await click("", "section[aria-label='Patch Notes'] > details > summary");
    await expectText("Tool permissions changed", ".patchNotes");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll(".patchNotes article .warning")]
      .map(node => node.closest("article").querySelector("b").textContent)`), ["real"]);
    await expectText("old/kit → new/kit", ".patchNotes");
  } else if (mode === "notes") {
    await click("History", "nav button");
    await click("Patch Notes", ".tabs button");
    await click("", "section[aria-label='Patch Notes'] > details > summary");
    await expectText("/verify-report", ".patchNotes");
    await expectText("Commands to explore", ".patchNotes");
    await click("Explain with AI", ".patchNotes summary");
    await expectText("Send excerpts to OpenAI");
    assert.ok(!requests.some(url => url.endsWith("/notes/explain")));
    await click("Send excerpts to OpenAI");
    await expectText("External requests are disabled in fixtures.");
    await expectText("/verify-report", ".patchNotes");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  } else if (mode === "history") {
    await click("History", "nav button");
    await expectText("Local changes to review");
    console.log(await evaluate("document.documentElement.outerHTML"));
  } else {
    const config = JSON.parse(await readFile(join(home, "overview-fixture.json"), "utf8"));
    const { codex, claude, instruction, cache, original, newer, ambiguous, alpha, beta, removed, failedRoot,
      linkedRemote, firstCommit, nextCommit, checkouts } = config;
    const register = (...paths) => api("sources", paths.map(path => ({ path, kind: path === instruction ? "Instruction" : "Skills" })));
    const checkLinked = () => api("linked/check", [beta]);

    await click("Add sources");
    await expectText("Choose your first sources");
    await register(codex, claude, instruction);
    await unlink(removed);
    await reload();
    await click("Scan locally");
    await expectText("1 file to inspect", ".overviewSummary");
    assert.equal(await evaluate("document.querySelector('nav .historyBadge').parentElement.getAttribute('aria-label')"),
      "History, 1 local change");
    await expectText("Same instructions", ".agentMatrix");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.summaryCard strong')].map(x => x.textContent)"), ["3", "2", "1"]);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.agentBars b')].map(x => x.textContent)"), ["1", "2"]);
    assert.equal(await text(".managementChart li"), "Unlinked\n3\n100.0%");
    assert.ok(requests.every(url => url.startsWith(base + "/") && !url.includes("/upstream") && !url.includes("/linked/")));
    await evaluate("document.querySelector('.summaryCard').focus()");
    await key("Enter", 13);
    await expectText("3 skill files");
    assert.equal(await evaluate("document.querySelectorAll('.row').length"), 3);
    await click("Overview", "nav button");
    await click("Skill names", ".summaryCard");
    await expectText("2 names");
    assert.equal(await evaluate("document.querySelectorAll('.row').length"), 2);
    await click("Overview", "nav button");
    await click("Codex", ".agentBars button");
    await expectText("Codex skill copies");
    assert.equal(await evaluate("document.querySelectorAll('.row').length"), 2);
    await fill(".search input", "alpha");
    await expectText("Search results", "h1");
    await key("Escape", 27);
    await expectText("Codex skill copies");
    await click("Overview", "nav button");
    await click("Unlinked", ".managementChart button");
    await expectText("3 skill files");
    await click("Scan locally");
    await until(() => evaluate("!document.querySelector('header button').disabled"), "management drill-down rescan");
    assert.equal(await evaluate("document.querySelectorAll('.row').length"), 3);

    await writeFile(alpha, "Edited alpha\n");
    await click("Scan locally");
    await until(() => evaluate("!document.querySelector('header button').disabled"), "alpha rescan");
    await click("Overview", "nav button");
    await expectText("Different instructions", ".agentMatrix");
    await click("1 skill name with different instructions");
    assert.equal(await text(".agentMatrix [aria-pressed=true]"), "Differences");
    await click("alpha", ".agentMatrix th button");
    await expectText("alpha copies");
    assert.equal(await evaluate("document.querySelectorAll('.row').length"), 2);

    await register(cache, failedRoot);
    await unlink(original);
    await mkdir(resolve(newer, ".."), { recursive: true });
    await writeFile(newer, "New cache\n");
    await mkdir(resolve(ambiguous, ".."), { recursive: true });
    await writeFile(ambiguous, "Another alpha\n");
    await rename(failedRoot, failedRoot + "-offline");
    await api("scan", {});
    await reload();
    await expectText("Multiple copies", ".agentMatrix");
    await click("All", ".agentMatrix button");
    await expectText("Unknown", ".agentMatrix");
    await expectText("long-skill-", ".agentMatrix");
    await click("1 source with incomplete scans");
    await expectText("Sources with incomplete scans");
    assert.equal(await evaluate("document.querySelectorAll('.sourceGrid .tracked').length"), 1);
    await click("Show all sources");
    assert.ok(await evaluate("document.querySelectorAll('.sourceGrid .tracked').length > 1"));
    await click("Overview", "nav button");
    await screenshot("desktop");
    await viewport(390, 844);
    await click("All", ".agentMatrix button");
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
    assert.ok(await evaluate("document.querySelector('.matrixScroll').scrollWidth > document.querySelector('.matrixScroll').clientWidth"));
    await screenshot("mobile");
    await click("Local changes", ".summaryCard");
    await expectText("Local changes to review");
    await click("replacement", ".row");
    await expectText("Previous cache path", "dialog[open]");
    await expectText("New cache path", "dialog[open]");
    await click("Open local diff", "dialog[open] button");
    await expectText("New cache", "dialog[open]");
    await screenshot("mobile-history");
    await click("Mark new path as reviewed", "dialog[open] button");
    await expectText("4 files");
    await click("replacement", ".row");
    await click("Mark as reviewed", "dialog[open] button");
    await viewport(1440, 1000);

    // Save through History with no prior snapshot, then refuse a review after the fixture changes on disk.
    await writeFile(instruction, "Unreviewed instruction\n");
    await click("Scan locally");
    await expectText("SOUL.md", ".columns");
    await click("SOUL.md", ".row");
    await click("Open local diff");
    await expectText("Previous version unavailable.");
    await click("Edit Markdown");
    await fill(".markdownEditor textarea", "Approved edit\n");
    await click("Preview diff");
    await expectText("Approved edit", ".markdownEditor");
    await click("Save and rescan");
    await until(async () => (await readFile(instruction, "utf8")).includes("Approved edit"), "saved fixture Markdown");
    await expectText("Mark as reviewed");
    await writeFile(instruction, "Changed after scan\n");
    await click("Mark as reviewed", ".inspector button");
    await expectText("scan", "[role=alert]");
    await click("Scan locally");
    await until(() => evaluate("!document.querySelector('header button').disabled"), "scan completion");
    for (let index = 0; index < 8 && !(await text("main")).includes("No known changes"); index++) {
      const before = await evaluate("document.querySelector('.historyBadge')?.textContent");
      await click("Mark as reviewed", ".inspector button");
      await until(async () => (await evaluate("document.querySelector('.historyBadge')?.textContent")) !== before, "review count change");
    }
    await expectText("No known changes");
    assert.equal(await text("[aria-label='History views'] [aria-pressed=true]"), "Local changes");
    assert.equal(await evaluate("document.querySelector('.historyBadge')"), null);
    await click("Scans", ".tabs button");
    await expectText("Historical results");

    await api("link", { path: beta, repository: linkedRemote, relativePath: "." });
    await checkLinked();
    await reload();
    await expectText("Linked checked", ".overviewSummary");
    const git = (...args) => execFileSync("git", ["-C", linkedRemote, ...args], { stdio: "pipe" });
    git("update-ref", "refs/heads/main", nextCommit, firstCommit);
    await checkLinked();
    await reload();
    await expectText("1 linked copy", ".overviewSummary");
    await click("1 linked copy", ".summaryCard button");
    await expectText("Update available", ".upstream details[open]");
    await click("Review changes", ".upstream button");
    await expectText("Update linked skill", "dialog[open]");
    await evaluate("document.querySelector('dialog[open] input[type=checkbox]').click()");
    await click("Update linked skill", "dialog[open] button");
    await expectText("Linked skill updated", ".outcomes");
    await expectText("beta", ".outcomes .patchNotes");
    await expectText("Patch notes", ".outcomes .patchNotes");
    await click("History", "nav button");
    await click("Activity", ".tabs button");
    await click("Restore backup");
    await expectText("Restore reviewed backup", "dialog[open]");
    await click("Cancel", "dialog[open] button");

    await checkLinked();
    await writeFile(beta, "Local linked edit\n");
    await checkLinked();
    await reload();
    await expectText("1 blocked", ".overviewSummary");
    assert.ok(!(await text(".overviewSummary")).includes("1 linked copy"));
    await click("Scan locally");
    await expectText("1 outdated", ".overviewSummary");
    await rename(linkedRemote, linkedRemote + "-offline");
    await checkLinked();
    await reload();
    await expectText("1 failed", ".overviewSummary");

    await register(...checkouts);
    await reload();
    await click("Check for updates", ".summaryCard button");
    await click("Find repositories");
    await expectText("3 repositories", ".upstream");
    const toggleCheckout = name => evaluate(`[...document.querySelectorAll('.upstream section .choice')].find(label =>
      label.textContent.includes(${JSON.stringify(name)})).querySelector('input').click()`);
    await toggleCheckout("first-git");
    await toggleCheckout("failed-git");
    await rename(config.failedRemote, config.failedRemote + "-offline");
    await click("Check for updates (2 repositories)");
    await expectText("2 checked · 1 failed · 1 with updates");
    await click("Overview", "nav button");
    await expectText("1 repository", ".overviewSummary");
    await expectText("1 unchecked", ".overviewSummary");
    await expectText("Last known results", ".overviewSummary");
    await click("Updates available for 1 repository");
    await expectText("Update available", ".upstream details[open]");
    await click("Scan locally");
    await until(() => evaluate("!document.querySelector('header button').disabled"), "local scan");
    await click("Overview", "nav button");
    await expectText("Previous Git check", ".overviewSummary");
    assert.ok(!(await text(".overviewSummary")).includes("1 repository"));
    await click("History", "nav button");
    await click("Scans", ".tabs button");
    await fill(".search input", "alpha");
    await expectText("Search results", "h1");
    await key("Escape", 27);
    await expectText("Historical results");
  }
} finally {
  socket?.close();
  chrome.kill();
}
