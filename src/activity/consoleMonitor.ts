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
  private drawn = 0;
  private timer?: ReturnType<typeof setInterval>;
  private readonly resize = () => this.render();

  constructor(private readonly output: Output, private readonly redact: (value: string) => string) {}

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
    if (this.live) this.output.off("resize", this.resize);
    this.live = false;
  }

  private clear(): void {
    if (!this.drawn) return;
    this.output.write("\x1b[" + this.drawn + "A\r\x1b[J");
    this.drawn = 0;
  }

  private render(): void {
    if (!this.started || !this.live || !this.enabled || this.pauseDepth) return;
    this.clear();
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
    this.output.write(lines.join("\r\n") + "\r\n");
    this.drawn = lines.length;
  }
}
