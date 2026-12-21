function brief(text: string) {
  const plain = text.replace(/[*\x60]/g, "").replace(/\s+/g, " ").trim();
  const sentence = plain.match(/^.{1,219}?[.!?](?=\s|$)/)?.[0];
  return sentence ?? (plain.length <= 220 ? plain : plain.slice(0, 217).replace(/\s+\S*$/, "") + "…");
}

export function skillGuide(text: string) {
  const markdown = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const header = markdown.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  const fields = header?.[1] ?? "";
  const body = markdown.slice(header?.[0].length ?? 0);
  // shortcut: handle common scalar forms until the project needs a full YAML reader.
  const value = fields.match(/^description:[ \t]*(.*(?:\n[ \t]+.*)*)/m)?.[1] ?? "";
  const description = value.trim().replace(/^[>|][-+]?\s*/, "").replace(/^(["'])([\s\S]*)\1$/, "$2");
  const intro = body.trim().replace(/^# .*\n/, "").trim().split(/\n\s*\n/)[0] ?? "";
  const commands = new Map<string, string>();
  const levels = new Map<string, string>();
  for (const line of body.split("\n")) {
    const level = line.match(/^\s*\|\s*[*\x60]*([\w-]+)[*\x60]*\s*\|\s*([^|]+)/);
    if (level?.[1] && level[2]) {
      const behavior = level[2].trim().replace(/^The rules above\./, "Apply the skill’s rules.");
      levels.set(level[1], behavior.length > 120 ? brief(behavior) : behavior);
    }
    if (commands.size >= 4) continue;
    const example = line.match(/\x60(\/[\w:-]+(?: [^\x60]{1,100})?)\x60/) ??
      line.match(/^\s*(?:[-*|]\s*)?(\/[\w:-]+(?: [\w<>[\].-]+)*?)(?=\s*(?:$|\||— |- |:))/) ??
      line.match(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?Run \x60((?:python3?|node|npx|bash|pwsh) [^\x60]{1,100})\x60/i);
    if (!example?.[1]) continue;
    const command = example[1];
    const modes = command.match(/^(\/[\w:-]+) ([\w-]+(?:\|[\w-]+)+)$/);
    if (modes) {
      for (const mode of modes[2]?.split("|") ?? []) {
        if (commands.size < 4) commands.set(modes[1] + " " + mode, "");
      }
    } else {
      const purpose = line.slice((example.index ?? 0) + example[0].length).match(/^\s*(?:[—–:|-])\s+([^|]+)/)?.[1];
      commands.set(command, purpose ? brief(purpose) : commands.get(command) ?? "");
    }
  }
  const stop = body.match(/until (?:the user|you) (?:say|says) ["“](stop [\w-]+)["”]/i)?.[1];
  if (stop && commands.size < 4) commands.set(stop, "Return to normal mode.");
  return {
    description: brief(description || (/^[\p{L}*]/u.test(intro) ? intro : "")),
    commands: Array.from(commands, ([command, purpose]) =>
      [command, purpose || levels.get(command.split(" ")[1] ?? "") || ""] as const),
  };
}
