import { redactSensitiveText } from "../redact.js";

const ACTIVITY_HIDDEN_ARGUMENT = /(?:token|secret|password|passwd|credential|authorization|cookie|prompt|content|body|patch|diff|stdin|stdout|stderr|env|payload|data|result|output|input|text|code|message|private|api[_-]?key|workspace[_-]?id|session[_-]?id|headers?)/i;

function safeActivityText(value: string): string {
  return redactSensitiveText(value)
    .replace(/--?(?:password|passwd|token|secret|api[-_]?key|auth(?:orization)?)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, "[REDACTED_ARGUMENT]")
    .replace(/\b(?:password|passwd|token|secret|api[-_]?key|authorization)\s*[:=]\s*(?:"[^"]*"|'[^']*'|\S+)/gi, "[REDACTED_ARGUMENT]")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function activityPatchPaths(patch: string): string[] {
  const paths = new Set<string>();
  for (const match of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/gm)) {
    const safe = safeActivityText(match[1]).slice(0, 72);
    if (safe) paths.add(safe);
  }
  for (const match of patch.matchAll(/^--- a\/(.+?)(?:\t|$)/gm)) {
    const safe = safeActivityText(match[1]).slice(0, 72);
    if (safe) paths.add(safe);
  }
  return [...paths].slice(0, 3);
}

function genericActivityPreview(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (ACTIVITY_HIDDEN_ARGUMENT.test(key)) {
      if (/(?:patch|diff)/i.test(key) && typeof value === "string") {
        const paths = activityPatchPaths(value);
        parts.push(paths.length ? `files=[${paths.join(", ")}]` : `${key}=${value.length} chars`);
      }
      if (parts.length >= 3) break;
      continue;
    }
    let summary = "";
    if (typeof value === "string") {
      let safe = safeActivityText(value);
      if (/url/i.test(key)) {
        try {
          const parsed = new URL(safe);
          safe = `${parsed.origin}${parsed.pathname}`;
        } catch {}
      }
      if (safe) summary = `"${safe.slice(0, 72)}${safe.length > 72 ? "…" : ""}"`;
    } else if (typeof value === "number" || typeof value === "boolean") {
      summary = String(value);
    } else if (Array.isArray(value)) {
      const items = value.slice(0, 2).map((item) => {
        if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
          const safe = safeActivityText(String(item));
          return safe ? safe.slice(0, 36) : "";
        }
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const fields = Object.entries(item).filter(([nestedKey, nestedValue]) =>
            !ACTIVITY_HIDDEN_ARGUMENT.test(nestedKey) &&
            (typeof nestedValue === "string" || typeof nestedValue === "number" || typeof nestedValue === "boolean")
          ).slice(0, 2).map(([nestedKey, nestedValue]) =>
            `${nestedKey}:${safeActivityText(String(nestedValue)).slice(0, 28)}`
          );
          return fields.length ? `{${fields.join(", ")}}` : "{}";
        }
        return "";
      }).filter(Boolean);
      summary = items.length ? `[${items.join("; ")}${value.length > 2 ? "; …" : ""}]` : `${value.length} items`;
    } else if (value && typeof value === "object") {
      const keys = Object.keys(value).filter((nestedKey) => !ACTIVITY_HIDDEN_ARGUMENT.test(nestedKey)).slice(0, 3);
      summary = keys.length ? `{${keys.join(", ")}${Object.keys(value).length > keys.length ? ", …" : ""}}` : "object";
    }
    if (summary) parts.push(`${key}=${summary}`);
    if (parts.length >= 3) break;
  }
  if (parts.length) return parts.join(" · ").slice(0, 220);
  const allKeys = Object.keys(args as Record<string, unknown>);
  const visibleKeys = allKeys.filter((key) => !ACTIVITY_HIDDEN_ARGUMENT.test(key)).slice(0, 4);
  if (visibleKeys.length) return `fields: ${visibleKeys.join(", ")}`;
  if (allKeys.some((key) => /workspace[_-]?id/i.test(key))) return "workspace=active";
  return allKeys.length ? "arguments omitted" : "no arguments";
}

function tailPath(value: string, max = 64): string {
  const safe = safeActivityText(value);
  return safe.length <= max ? safe : "…" + safe.slice(-(max - 1));
}

export function activityArgumentPreview(tool: string, args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return genericActivityPreview(args);
  const a = args as Record<string, unknown>;
  const str = (key: string) => typeof a[key] === "string" && !ACTIVITY_HIDDEN_ARGUMENT.test(key)
    ? safeActivityText(a[key] as string) : "";
  const file = str("path");
  const root = str("root");
  const location = file || root;
  if (tool === "read" && file) {
    const start = typeof a.start_line === "number" ? a.start_line : 1;
    const end = typeof a.end_line === "number" ? a.end_line : undefined;
    return tailPath(file) + (end !== undefined ? ":" + start + "–" + end : a.start_line !== undefined ? ":" + start : "");
  }
  if (tool === "search" && str("query")) {
    const query = str("query");
    const short = query.length > 80 ? query.slice(0, 79) + "…" : query;
    return (a.regex === true ? "/" + short + "/" : short) + (location ? " in " + tailPath(location, 50) : "");
  }
  if (["bash", "proc_start"].includes(tool) && str("command")) {
    const command = str("command");
    return command.length > 80 ? command.slice(0, 79) + "…" : command;
  }
  if (["read_many", "search_many"].includes(tool) && Array.isArray(a.items)) {
    const items = a.items;
    const examples = items.slice(0, 2).map(item => {
      if (!item || typeof item !== "object") return "";
      const v = (item as Record<string, unknown>)[tool === "read_many" ? "path" : "query"];
      return typeof v === "string" ? tailPath(v, 44) : "";
    }).filter(Boolean);
    return items.length + (tool === "read_many" ? " files" : " queries") + (examples.length ? ": " + examples.join(", ") : "") + (items.length > 2 ? " +" + (items.length - 2) : "");
  }
  if (tool === "apply_patch" && typeof a.patch === "string") {
    const paths = activityPatchPaths(a.patch);
    return paths.length ? paths.map(p => tailPath(p, 48)).join(", ") : "patch: " + a.patch.length + " chars";
  }
  if (tool === "show_changes") {
    return (file ? tailPath(file) : "workspace") + (a.since === "workspace" || !str("since") ? "" : " · " + str("since").slice(0, 32)) + (a.staged === true ? " · staged" : "");
  }
  if (["edit", "write", "tree", "open_workspace", "open_current_workspace"].includes(tool) && location) {
    const depth = typeof a.max_depth === "number" ? " depth=" + a.max_depth : "";
    return tailPath(location) + depth;
  }
  // Unknown tools keep the existing bounded, redacted generic preview.
  return genericActivityPreview(args);
}
