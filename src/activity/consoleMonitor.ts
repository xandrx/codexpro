import type { WriteStream } from "node:tty";

type Status = "started" | "ok" | "error";
export interface ActivityRow {
  id: string;
  tool: string;
  detail: string;
  startedAt: string;
  status: Status;
  durationMs?: number;
}

const PREFIX = "[CodexPro Activity] ";
const HISTORY_LIMIT = 10;
const TITLE_REFRESH_MS = 80;
const TITLE_IDLE_GRACE_MS = 1200;
const TITLE_SLOW_AFTER_MS = 5000;
const TITLE_PULSE_AFTER_MS = 30000;
const TITLE_VERY_SLOW_AFTER_MS = 120000;
const TITLE_FAST_FRAME_MS = 140;
const TITLE_SLOW_FRAME_MS = 260;
const TITLE_PULSE_FRAME_MS = 360;
const TITLE_VERY_SLOW_FRAME_MS = 520;

type TitleAnimationKind = "default" | "search" | "files" | "terminal" | "git" | "network" | "mixed";

const TITLE_ROTATION_FRAMES: Readonly<Record<TitleAnimationKind, readonly string[]>> = {
  default: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧"],
  search: ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"],
  files: ["▖", "▘", "▝", "▗", "▞", "▚", "▟", "▙"],
  terminal: ["⠁", "⠂", "⠄", "⡀", "⢀", "⠠", "⠐", "⠈"],
  git: ["↻", "↗", "⟳", "↘", "↺", "↙", "⟲", "↖"],
  network: ["⇢", "↘", "⇣", "↙", "⇠", "↖", "⇡", "↗"],
  mixed: ["✣", "✳", "✦", "✧", "✩", "✪", "✫", "✬"]
};
const TITLE_PULSE_FRAMES = ["·", "˙", "˚", "○", "◌", "○", "˚", "˙"] as const;

interface WindowTitlePort {
  get(): string;
  set(value: string): void;
}

function defaultWindowTitlePort(): WindowTitlePort | undefined {
  if (process.platform !== "win32") return undefined;
  return {
    get: () => process.title,
    set: value => { process.title = value; }
  };
}

function titleAnimationKind(tool: string): TitleAnimationKind {
  const name = tool.toLowerCase();
  if (/^(?:search(?:_|$)|find(?:_|$)|click(?:_|$)|web(?:_|$)|browser(?:_|$)|codex_sessions$|read_codex_session|search_codex_session)/.test(name)) return "search";
  if (/^(?:bash$|proc_|start_workspace_process$|workspace_process_|read_workspace_process_|stop_workspace_process$|run_checks$|start_checks$|start_verification$|job_|goal_)/.test(name)) return "terminal";
  if (/^git_/.test(name) || name === "git") return "git";
  if (/^(?:probe_local_service$|http_|request_|fetch_|openai_|tunnel_|mcp_)/.test(name)) return "network";
  if (/^(?:read$|read_many$|write$|edit$|apply_patch$|apply_change_set$|show_changes$|tree$|open_workspace$|open_current_workspace$|read_notebook$|inspect_table$|inspect_dependency$|inspect_workspace$|workspace_snapshot$|export_file$|import_file$)/.test(name)) return "files";
  return "default";
}

function clean(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim();
}

// Conservative cell count avoids wrapping even on terminals with wide Unicode glyphs.
export function cellWidth(value: string): number {
  return Array.from(value).reduce((sum, char) => sum + (char.codePointAt(0)! > 127 ? 2 : 1), 0);
}

function fit(value: string, width: number, tail = false): string {
  if (width <= 0) return "";
  if (cellWidth(value) <= width) return value;
  if (width < 3) return ".".repeat(width);
  const chars = Array.from(value);
  if (tail) chars.reverse();
  let result = "", used = 2;
  for (const char of chars) {
    const n = cellWidth(char);
    if (used + n > width) break;
    result = tail ? char + result : result + char;
    used += n;
  }
  return tail ? "…" + result : result + "…";
}

function duration(ms: number, running: boolean): string {
  const value = Math.max(0, Number.isFinite(ms) ? ms : 0);
  if (value >= 3600000) return Math.floor(value / 3600000) + "h" + Math.floor(value / 60000) % 60 + "m";
  if (value >= 60000 && running) return Math.floor(value / 60000) + "m" + Math.floor(value / 1000) % 60 + "s";
  if (running) return Math.floor(value / 1000) + "s";
  return value >= 1000 ? (value / 1000).toFixed(1) + "s" : Math.floor(value) + "ms";
}

export function formatActivityRow(row: ActivityRow, now = Date.now(), width = 120, toolWidth = 16, color = false): string {
  const started = Date.parse(row.startedAt);
  const time = Number.isFinite(started) ? new Date(started).toLocaleTimeString("en-GB", { hour12: false }) : "--:--:--";
  const running = row.status === "started";
  const elapsed = running ? Math.max(0, now - started) : row.durationMs ?? 0;
  const mark = running ? "●" : row.status === "ok" ? "✓" : "×";
  const timing = duration(elapsed, running).padStart(7);
  const name = fit(clean(row.tool), toolWidth);
  const prefix = time + " " + mark + " " + timing + " " + name;
  if (cellWidth(prefix) >= width) return fit(prefix, width);
  const padding = " ".repeat(Math.max(1, toolWidth - cellWidth(name) + 1));
  const pathTool = ["read", "write", "edit", "show_changes", "tree", "open_workspace", "open_current_workspace"].includes(row.tool);
  const detail = fit(clean(row.detail), Math.max(0, width - cellWidth(prefix) - padding.length), pathTool);
  const line = prefix + (detail ? padding + detail : "");
  if (!color) return line;
  const code = running ? (elapsed >= 30000 ? "1;33" : "33") : row.status === "ok" ? "32" : "31";
  return "\x1b[90m" + time + "\x1b[0m \x1b[" + code + "m" + mark + " " + timing + "\x1b[0m " + name + (detail ? padding + detail : "");
}

type Output = Pick<WriteStream, "write" | "isTTY" | "columns" | "rows" | "on" | "off">;

export class ConsoleActivityMonitor {
  private readonly active = new Map<string, ActivityRow>();
  private readonly history: ActivityRow[] = [];
  private enabled = true;
  private started = false;
  private live = false;
  private pauseDepth = 0;
  private renderedLines: string[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private titleTimer?: ReturnType<typeof setInterval>;
  private readonly windowTitle?: WindowTitlePort;
  private baseWindowTitle = "";
  private lastAppliedWindowTitle?: string;
  private lastActivityAt = 0;
  private lastActivityTool = "";
  private lastActivityDurationMs = 0;
  private titleFrame = 0;
  private lastTitleFrameAt = 0;
  private titleAnimationKey = "";
  private readonly resize = () => { this.clear(); this.render(); };

  constructor(
    private readonly output: Output,
    private readonly redact: (value: string) => string,
    windowTitle: WindowTitlePort | undefined = defaultWindowTitlePort()
  ) {
    this.windowTitle = windowTitle;
    this.baseWindowTitle = windowTitle?.get() ?? "";
  }

  get isEnabled(): boolean { return this.enabled; }

  snapshot(): ActivityRow[] {
    return [...this.active.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .concat(this.history).map(row => ({ ...row }));
  }

  consumeLine(line: string): boolean {
    if (!line.startsWith(PREFIX)) return false;
    let e: any;
    try { e = JSON.parse(line.slice(PREFIX.length)); } catch { return true; }
    if (!e || typeof e.id !== "string" || typeof e.tool !== "string" || typeof e.startedAt !== "string" ||
        !["started", "ok", "error"].includes(e.status)) return true;
    let row = this.active.get(e.id);
    if (e.status === "started") {
      if (row || this.history.some(item => item.id === e.id)) return true;
      row = { id: e.id, tool: clean(e.tool).slice(0, 64),
        detail: typeof e.detail === "string" ? clean(this.redact(e.detail)).slice(0, 220) : "",
        startedAt: e.startedAt, status: "started" };
      this.active.set(row.id, row);
    } else {
      if (!row) return true;
      this.active.delete(e.id);
      row.status = e.status;
      if (Number.isFinite(e.durationMs)) row.durationMs = Math.max(0, Math.floor(e.durationMs));
      this.history.unshift(row);
      this.history.splice(HISTORY_LIMIT);
    }
    const activityAt = Date.now();
    this.lastActivityAt = activityAt;
    this.lastActivityTool = row.tool;
    const startedAt = Date.parse(row.startedAt);
    this.lastActivityDurationMs = e.status === "started" ? 0 :
      Number.isFinite(e.durationMs) ? Math.max(0, Math.floor(e.durationMs)) :
      Number.isFinite(startedAt) ? Math.max(0, activityAt - startedAt) : 0;
    this.updateWindowTitle(true);
    if (this.started && this.enabled) {
      if (this.live) this.render();
      else this.output.write(formatActivityRow(row, Date.now(), 160) + "\n");
    }
    return true;
  }

  start(interactive: boolean): void {
    if (this.started) return;
    this.started = true;
    this.live = Boolean(interactive && this.output.isTTY && process.env.TERM !== "dumb");
    if (this.live) {
      this.output.on("resize", this.resize);
      this.timer = setInterval(() => { if (this.active.size) this.render(); }, 1000);
      this.timer.unref();
      this.render();
    } else if (this.enabled) {
      for (const row of this.snapshot().reverse()) this.output.write(formatActivityRow(row, Date.now(), 160) + "\n");
    }
    this.updateWindowTitle(true);
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    if (!this.enabled) this.clear();
    else if (this.started && !this.live) {
      for (const row of this.snapshot().reverse()) this.output.write(formatActivityRow(row, Date.now(), 160) + "\n");
    } else this.render();
    return this.enabled;
  }

  suspend(): void {
    if (this.pauseDepth++ === 0) this.clear();
  }

  resume(): void {
    if (this.pauseDepth > 0) this.pauseDepth--;
    if (this.pauseDepth === 0) this.render();
  }

  stop(): void {
    this.clear();
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.stopTitleTimer();
    if (this.live) this.output.off("resize", this.resize);
    this.live = false;
    this.restoreWindowTitle();
  }

  private clear(): void {
    if (!this.renderedLines.length) return;
    this.output.write("\x1b[" + this.renderedLines.length + "A\r\x1b[J");
    this.renderedLines = [];
  }

  private drawLines(lines: string[]): void {
    const previous = this.renderedLines;
    if (!previous.length) {
      this.output.write(lines.join("\r\n") + "\r\n");
      this.renderedLines = lines;
      return;
    }

    const previousCount = previous.length;
    const sharedCount = Math.min(previousCount, lines.length);
    let updates = "";

    // The cursor is kept immediately below the block. Visit only rows whose
    // contents changed, then return to the same anchor before the next row.
    for (let index = 0; index < sharedCount; index++) {
      if (previous[index] === lines[index]) continue;
      updates += "\x1b[" + previousCount + "A";
      if (index) updates += "\x1b[" + index + "B";
      updates += "\r\x1b[2K" + lines[index];
      updates += "\x1b[" + (previousCount - index) + "B\r";
    }

    if (lines.length > previousCount) {
      updates += lines.slice(previousCount).join("\r\n") + "\r\n";
    } else if (lines.length < previousCount) {
      for (let index = lines.length; index < previousCount; index++) {
        updates += "\x1b[" + previousCount + "A";
        if (index) updates += "\x1b[" + index + "B";
        updates += "\r\x1b[2K\x1b[" + (previousCount - index) + "B\r";
      }
      updates += "\x1b[" + (previousCount - lines.length) + "A\r";
    }

    if (updates) this.output.write(updates);
    this.renderedLines = lines;
  }

  private render(): void {
    if (!this.started || !this.live || !this.enabled || this.pauseDepth) return;
    const width = Math.max(1, (this.output.columns || 80) - 1);
    const room = Math.max(0, (this.output.rows || 24) - 3);
    const rows = this.snapshot();
    const visible = rows.slice(0, room);
    const hidden = rows.length - visible.length;
    const header = "MCP Activity | " + this.active.size + " active | " + this.history.length + " recent" + (hidden ? " | +" + hidden + " hidden" : "");
    const toolWidth = Math.min(22, Math.max(8, Math.floor(width / 5)), Math.max(8, ...visible.map(row => cellWidth(row.tool))));
    const now = Date.now();
    const color = !process.env.NO_COLOR;
    const lines = [fit(header, width), ...visible.map(row => formatActivityRow(row, now, width, toolWidth, color)),
      fit("[A] Monitor OFF  [H] Help  [Q] Quit", width)];
    this.drawLines(lines);
  }

  private updateWindowTitle(force = false): void {
    if (!this.windowTitle || !this.started || !this.output.isTTY) return;
    const current = this.windowTitle.get();
    if (this.lastAppliedWindowTitle === undefined || current !== this.lastAppliedWindowTitle) {
      this.baseWindowTitle = current;
      this.lastAppliedWindowTitle = undefined;
    }

    const now = Date.now();
    const activeRows = [...this.active.values()];
    const recentlyActive = this.lastActivityAt > 0 && now - this.lastActivityAt < TITLE_IDLE_GRACE_MS;
    if (activeRows.length === 0 && !recentlyActive) {
      this.restoreWindowTitle();
      this.stopTitleTimer();
      this.titleAnimationKey = "";
      this.lastTitleFrameAt = 0;
      return;
    }

    const state = this.resolveTitleAnimation(now, activeRows);
    const animationKey = `${state.mode}:${state.kind}`;
    if (animationKey !== this.titleAnimationKey) {
      this.titleAnimationKey = animationKey;
      this.titleFrame = 0;
      this.lastTitleFrameAt = 0;
    }
    if (!force && now - this.lastTitleFrameAt < state.frameIntervalMs) {
      this.ensureTitleTimer();
      return;
    }

    this.lastTitleFrameAt = now;
    const frames = state.mode === "pulse" ? TITLE_PULSE_FRAMES : TITLE_ROTATION_FRAMES[state.kind];
    const frame = frames[this.titleFrame++ % frames.length];
    const next = this.baseWindowTitle ? `${frame} ${this.baseWindowTitle}` : frame;
    if (next !== current) {
      this.windowTitle.set(next);
      this.lastAppliedWindowTitle = next;
    }
    this.ensureTitleTimer();
  }

  private resolveTitleAnimation(now: number, activeRows: ActivityRow[]): {
    kind: TitleAnimationKind;
    mode: "rotate" | "pulse";
    frameIntervalMs: number;
  } {
    let kind: TitleAnimationKind;
    let elapsedMs: number;
    if (activeRows.length > 0) {
      const oldest = activeRows.reduce((currentOldest, candidate) => {
        const candidateStart = Date.parse(candidate.startedAt);
        const oldestStart = Date.parse(currentOldest.startedAt);
        return Number.isFinite(candidateStart) && (!Number.isFinite(oldestStart) || candidateStart < oldestStart)
          ? candidate : currentOldest;
      });
      const kinds = new Set(activeRows.map(row => titleAnimationKind(row.tool)));
      kind = kinds.size > 1 ? "mixed" : titleAnimationKind(oldest.tool);
      const started = Date.parse(oldest.startedAt);
      elapsedMs = Number.isFinite(started) ? Math.max(0, now - started) : 0;
    } else {
      kind = titleAnimationKind(this.lastActivityTool);
      elapsedMs = this.lastActivityDurationMs;
    }

    const mode = elapsedMs >= TITLE_PULSE_AFTER_MS ? "pulse" : "rotate";
    const frameIntervalMs = elapsedMs >= TITLE_VERY_SLOW_AFTER_MS ? TITLE_VERY_SLOW_FRAME_MS :
      elapsedMs >= TITLE_PULSE_AFTER_MS ? TITLE_PULSE_FRAME_MS :
      elapsedMs >= TITLE_SLOW_AFTER_MS ? TITLE_SLOW_FRAME_MS : TITLE_FAST_FRAME_MS;
    return { kind, mode, frameIntervalMs };
  }

  private ensureTitleTimer(): void {
    if (this.titleTimer || !this.windowTitle || !this.started || !this.output.isTTY) return;
    this.titleTimer = setInterval(() => this.updateWindowTitle(), TITLE_REFRESH_MS);
    this.titleTimer.unref();
  }

  private stopTitleTimer(): void {
    if (this.titleTimer) clearInterval(this.titleTimer);
    this.titleTimer = undefined;
  }

  private restoreWindowTitle(): void {
    if (!this.windowTitle || this.lastAppliedWindowTitle === undefined) return;
    if (this.windowTitle.get() === this.lastAppliedWindowTitle) {
      this.windowTitle.set(this.baseWindowTitle);
    }
    this.lastAppliedWindowTitle = undefined;
  }
}
