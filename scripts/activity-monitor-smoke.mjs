import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ConsoleActivityMonitor, formatActivityRow, cellWidth } from '../dist/activity/consoleMonitor.js';
import { activityArgumentPreview } from '../dist/activity/preview.js';

class Terminal extends EventEmitter {
  constructor(isTTY = true) {
    super();
    this.isTTY = isTTY;
    this.columns = 78;
    this.rows = 24;
    this.writes = [];
  }
  write(value) { this.writes.push(value); return true; }
}
const prefix = '[CodexPro Activity] ';
const startedAt = new Date(Date.now() - 34000).toISOString();
const call = (id, status, detail = 'src/very/long/path/to/application/managed_live_routes.py', tool = 'show_changes', eventStartedAt = startedAt) =>
  prefix + JSON.stringify({ id, tool, startedAt: eventStartedAt, status, detail, ...(status !== 'started' ? { durationMs: 71600 } : {}) });

assert.equal(activityArgumentPreview('read', { path: 'src/a.ts', start_line: 4, end_line: 12, workspace_id: 'hidden' }), 'src/a.ts:4–12');
assert.equal(activityArgumentPreview('show_changes', { path: 'src/a.ts', since: 'workspace', mark_reviewed: false }), 'src/a.ts');
assert.equal(activityArgumentPreview('search', { query: 'foo', regex: true, root: 'tests' }), '/foo/ in tests');
assert.equal(activityArgumentPreview('bash', { command: 'npm run build' }), 'npm run build');
assert.ok(!activityArgumentPreview('bash', { command: 'tool --token replace-me' }).includes('replace-me'));
assert.ok(!activityArgumentPreview('other', { workspace_id: 'private-id', prompt: 'hidden prompt' }).includes('hidden prompt'));
assert.ok(!activityArgumentPreview('write', { path: 'src/a.ts', content: 'hidden source' }).includes('hidden source'));

const tty = new Terminal();
const originalWindowTitle = 'C:\\Windows\\system32\\cmd.exe';
const searchTitleFrames = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];
const fileTitleFrames = ['▖', '▘', '▝', '▗', '▞', '▚', '▟', '▙'];
const terminalTitleFrames = ['⠁', '⠂', '⠄', '⡀', '⢀', '⠠', '⠐', '⠈'];
const mixedTitleFrames = ['✣', '✳', '✦', '✧', '✩', '✪', '✫', '✬'];
const pulseTitleFrames = ['·', '˙', '˚', '○', '◌', '○', '˚', '˙'];
const observedTitleFrames = [];
const windowTitle = {
  value: originalWindowTitle,
  get() { return this.value; },
  set(value) { this.value = value; observedTitleFrames.push(Array.from(value)[0]); }
};
const monitor = new ConsoleActivityMonitor(tty, v => v.replace(/secret-value/g, '[REDACTED]'), windowTitle);
monitor.consumeLine(call('long', 'started', undefined, 'search', new Date(Date.now() - 500).toISOString()));
const previousTerm = process.env.TERM;
process.env.TERM = 'xterm-256color';
monitor.start(true);
try {
  assert.ok(searchTitleFrames.includes(windowTitle.value[0]), 'search activity should use its directional animation');
  assert.ok(windowTitle.value.endsWith(originalWindowTitle), 'the original terminal title should be preserved');
  const firstTitleFrame = windowTitle.value[0];
  const beforeLiveRefresh = tty.writes.length;
  await new Promise(resolve => setTimeout(resolve, 1300));
  assert.notEqual(windowTitle.value[0], firstTitleFrame, 'the terminal title frame should animate while work is active');
  assert.equal(new Set(observedTitleFrames.filter(frame => searchTitleFrames.includes(frame))).size, 8,
    'short search activity should visit all eight rotation frames');
  const liveRefreshWrites = tty.writes.slice(beforeLiveRefresh);
  assert.ok(liveRefreshWrites.length > 0, 'the active row should receive a periodic refresh');
  for (const write of liveRefreshWrites) {
    assert.equal((write.match(/\x1b\[2K/g) || []).length, 1,
      'periodic refresh should erase and rewrite only the active row');
    assert.ok(!write.includes('\x1b[J'), 'periodic refresh must not clear the whole activity block');
    assert.ok(!write.includes('MCP Activity'), 'unchanged header should not be redrawn');
  }
  for (let i = 0; i < 13; i++) {
    monitor.consumeLine(call('c' + i, 'started'));
    monitor.consumeLine(call('c' + i, 'ok'));
  }
  assert.equal(monitor.snapshot().length, 11);
  assert.equal(monitor.snapshot()[0].id, 'long');
  assert.equal(monitor.snapshot()[1].id, 'c12');
  assert.equal(monitor.snapshot().at(-1).id, 'c3');
  monitor.consumeLine(call('long', 'error', undefined, 'search'));
  assert.equal(monitor.snapshot().length, 10);
  assert.equal(monitor.snapshot()[0].status, 'error');
  assert.equal(monitor.snapshot()[0].durationMs, 71600);

  monitor.consumeLine(call('another', 'started', 'src/long/secret-value/file.ts\u001b[2J', 'read', new Date(Date.now() - 500).toISOString()));
  await new Promise(resolve => setTimeout(resolve, 1600));
  assert.equal(new Set(observedTitleFrames.filter(frame => fileTitleFrames.includes(frame))).size, 8,
    'file tools should use their own eight-frame animation');
  assert.ok(!monitor.snapshot()[0].detail.includes('secret-value'));
  assert.ok(!monitor.snapshot()[0].detail.includes('\u001b'));
  assert.ok(tty.writes.some(text => text.includes('\x1b[2K')), 'changed rows should be updated in place');
  assert.ok(!tty.writes.some(text => /\x1b\[\d+A\r\x1b\[J/.test(text)),
    'ordinary activity updates must not clear the whole activity block');
  tty.columns = 54;
  tty.rows = 7;
  tty.emit('resize');
  const frame = tty.writes.at(-1).replace(/\x1b\[[0-9;]*m/g, '');
  const lines = frame.trimEnd().split('\r\n');
  assert.ok(lines.length <= tty.rows - 1);
  assert.ok(lines.every(line => cellWidth(line) <= tty.columns - 1));
  assert.match(lines[0], /hidden/);

  monitor.consumeLine(call('parallel', 'started', undefined, 'bash', new Date(Date.now() - 500).toISOString()));
  await new Promise(resolve => setTimeout(resolve, 1600));
  assert.equal(new Set(observedTitleFrames.filter(frame => mixedTitleFrames.includes(frame))).size, 8,
    'simultaneous tool categories should use the eight-frame parallel animation');
  monitor.consumeLine(call('parallel', 'ok', undefined, 'bash'));

  monitor.suspend();
  const before = tty.writes.length;
  monitor.consumeLine(call('another', 'ok', undefined, 'read'));
  assert.equal(tty.writes.length, before);
  monitor.resume();
  assert.ok(tty.writes.length > before);
  observedTitleFrames.length = 0;
  monitor.consumeLine(call('terminal-only', 'started', undefined, 'bash', new Date(Date.now() - 500).toISOString()));
  await new Promise(resolve => setTimeout(resolve, 1600));
  assert.equal(new Set(observedTitleFrames.filter(frame => terminalTitleFrames.includes(frame))).size, 8,
    'terminal tools should use their own eight-frame dot animation');
  monitor.consumeLine(call('terminal-only', 'ok', undefined, 'bash'));
  assert.equal(monitor.toggle(), false);
  const disabled = tty.writes.length;
  monitor.consumeLine(call('disabled', 'started', undefined, 'show_changes', new Date().toISOString()));
  assert.ok(fileTitleFrames.includes(windowTitle.value[0]), 'the title indicator should remain active when the visual monitor is toggled off');
  monitor.consumeLine(call('disabled', 'ok', undefined, 'show_changes'));
  assert.equal(tty.writes.length, disabled);
  assert.equal(monitor.toggle(), true);
  assert.equal(monitor.snapshot()[0].id, 'disabled');
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(windowTitle.value, originalWindowTitle, 'the original title should return after activity becomes idle');
  observedTitleFrames.length = 0;
  monitor.consumeLine(call('stopping', 'started', undefined, 'bash'));
  assert.equal(windowTitle.value[0], pulseTitleFrames[0], 'long-running tools should switch to the pulse animation');
  await new Promise(resolve => setTimeout(resolve, 3100));
  assert.deepEqual(observedTitleFrames.slice(0, 8), pulseTitleFrames,
    'long-running tools should play the complete eight-phase pulse cycle');
  monitor.stop();
  assert.equal(windowTitle.value, originalWindowTitle, 'stopping the monitor should restore the original title');
} finally {
  monitor.stop();
  if (previousTerm === undefined) delete process.env.TERM;
  else process.env.TERM = previousTerm;
}
assert.equal(tty.listenerCount('resize'), 0);

const row = { id: 'x', tool: 'read', startedAt, status: 'ok', durationMs: 821,
  detail: 'src/very/long/directory/structure/final_filename.py' };
const compact = formatActivityRow(row, Date.now(), 58, 8);
assert.ok(compact.endsWith('final_filename.py'), compact);
assert.match(compact, /821ms/);
assert.ok(cellWidth(compact) <= 58);
assert.equal(formatActivityRow({ ...row, detail: '😀'.repeat(100) }, Date.now(), 47, 8).includes('\n'), false);

const pipe = new Terminal(false);
const pipeTitle = { value: 'pipe title', get() { return this.value; }, set(value) { this.value = value; } };
const feed = new ConsoleActivityMonitor(pipe, v => v, pipeTitle);
feed.start(false);
feed.consumeLine(call('p', 'started'));
feed.consumeLine(call('p', 'ok'));
assert.equal(pipeTitle.value, 'pipe title', 'non-TTY output should not update the terminal title');
assert.equal(pipe.writes.length, 2);
assert.ok(pipe.writes.every(line => !line.includes('\x1b')));
assert.equal(feed.consumeLine('regular output'), false);
assert.equal(feed.consumeLine(prefix + 'invalid'), true);
feed.stop();
console.log('activity monitor smoke passed');
