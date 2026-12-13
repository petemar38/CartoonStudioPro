// Desktop telemetry -> LLM context and proactive triggers. Pure logic: the
// main process gathers snapshots (active window, idle time, system load) and
// this module decides what the model gets to see and when Cornelius should
// speak up on his own.

/**
 * Snapshot shape (all fields optional except `time`):
 * { time: ms epoch, idleSeconds, idleState: 'active'|'idle'|'locked'|'unknown',
 *   activeWindow: { app, title, pid, source } | null, selfFocused: boolean,
 *   system: { cpuLoad: 0..1, memoryUsed: 0..1, onBattery: boolean|null, platform } }
 */

const quote = (value, max) => JSON.stringify(String(value).replace(/\s+/g, ' ').trim().slice(0, max));

/**
 * Privacy modes for what the model is told about the focused window:
 *   'full'  application name and window title
 *   'app'   application name only
 *   'none'  nothing about the window (idle time, clock and load are still sent)
 */
export function redactTitle(title, mode = 'full') {
  if (!title || mode !== 'full') return '';
  return String(title);
}

/** One compact line of desktop context for the prompt. */
export function formatDesktopContext(snapshot, { titles = 'full', now = snapshot?.time } = {}) {
  if (!snapshot) return '';
  const parts = [];
  const focused = snapshot.activeWindow;
  if (focused?.app && titles !== 'none') parts.push(`app=${quote(focused.app, 40)}`);
  const title = redactTitle(focused?.title, titles);
  if (title) parts.push(`window=${quote(title, 80)}`);
  if (Number.isFinite(snapshot.idleSeconds)) parts.push(`idle=${Math.round(snapshot.idleSeconds)}s`);
  if (snapshot.idleState === 'locked') parts.push('screen=locked');
  if (Number.isFinite(now)) {
    const date = new Date(now);
    parts.push(`time=${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`);
  }
  if (Number.isFinite(snapshot.system?.cpuLoad)) parts.push(`cpu=${Math.round(snapshot.system.cpuLoad * 100)}%`);
  if (snapshot.system?.onBattery === true) parts.push('power=battery');
  return parts.length ? `[desktop] ${parts.join('; ')}` : '';
}

export const DEFAULT_TRIGGERS = Object.freeze({
  focusDwellSeconds: 4,        // a newly focused app must stay focused this long
  idleAfterSeconds: 180,       // the user counts as away after this
  cooldownSeconds: 90,         // minimum gap between unprompted remarks
  minAwaySeconds: 60,          // "welcome back" only after being away at least this long
});

/**
 * Turns the snapshot stream into trigger events:
 *   { type: 'focus_change', from, to, title } | { type: 'idle_start', seconds } | { type: 'idle_end', awaySeconds }
 */
export class TelemetryTriggers {
  constructor(options = {}) {
    this.options = { ...DEFAULT_TRIGGERS, ...options };
    this.settledApp = null;         // last app that was focused long enough
    this.candidate = null;          // { app, title, since }
    this.away = false;
    this.awaySince = 0;
    this.lastFired = -Infinity;
    this.latest = null;
  }

  /** @returns trigger event or null */
  update(snapshot) {
    this.latest = snapshot;
    const now = snapshot.time / 1000;
    const { focusDwellSeconds, idleAfterSeconds, cooldownSeconds, minAwaySeconds } = this.options;
    const cool = now - this.lastFired >= cooldownSeconds;
    const idle = Number(snapshot.idleSeconds) || 0;
    const locked = snapshot.idleState === 'locked';

    // Presence.
    if (!this.away && (idle >= idleAfterSeconds || locked)) {
      this.away = true; this.awaySince = now - idle;
      if (cool && !locked) { this.lastFired = now; return { type: 'idle_start', seconds: Math.round(idle) }; }
      return null;
    }
    if (this.away && idle < Math.min(10, idleAfterSeconds) && !locked) {
      this.away = false;
      const awaySeconds = Math.round(now - this.awaySince);
      this.candidate = null;
      if (awaySeconds >= minAwaySeconds) { this.lastFired = now; return { type: 'idle_end', awaySeconds }; }
      return null;
    }
    if (this.away) return null;

    // Focus.
    const focused = snapshot.activeWindow;
    if (!focused?.app || snapshot.selfFocused) { this.candidate = null; return null; }
    if (this.settledApp === null) { this.settledApp = focused.app; return null; }
    if (focused.app === this.settledApp) { this.candidate = null; return null; }
    if (!this.candidate || this.candidate.app !== focused.app) { this.candidate = { app: focused.app, title: focused.title || '', since: now }; return null; }
    this.candidate.title = focused.title || this.candidate.title;
    if (now - this.candidate.since < focusDwellSeconds) return null;
    const event = { type: 'focus_change', from: this.settledApp, to: focused.app, title: this.candidate.title };
    this.settledApp = focused.app; this.candidate = null;
    if (!cool) return null;
    this.lastFired = now;
    return event;
  }
}

/** The instruction given to the model for an unprompted remark. */
export function describeTrigger(trigger, { titles = 'full' } = {}) {
  const tail = 'React out loud in ONE short sentence, in character, with a fitting gesture. Do not ask what they need.';
  switch (trigger.type) {
    case 'focus_change': {
      if (titles === 'none') return `[event] The user switched to a different application. ${tail}`;
      const title = redactTitle(trigger.title, titles);
      return `[event] The user switched from ${quote(trigger.from, 40)} to ${quote(trigger.to, 40)}${title ? ` (window ${quote(title, 80)})` : ''}. ${tail}`;
    }
    case 'idle_start':
      return `[event] The user has not touched the computer for ${Math.round(trigger.seconds / 60)} minutes. ${tail}`;
    case 'idle_end':
      return `[event] The user is back after ${Math.max(1, Math.round(trigger.awaySeconds / 60))} minutes away. ${tail}`;
    default:
      return `[event] ${trigger.type}. ${tail}`;
  }
}
