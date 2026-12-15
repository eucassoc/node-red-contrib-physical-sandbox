/**
 * MQTT's messages into the pane, as `ps out` takes them (and a `ps in` of 0.7 that still has wires
 * into it, for one version): what was the input side of `ps in` up to 0.7.
 *
 * A payload without `at` is given the time it came (the hub's clock, in ms), on a copy; one with `at`
 * keeps its own. Each `ps/<site>/<id>/<kind>` message (its payload an object, JSON text or a Buffer,
 * as `mqtt in` gives it by its Output setting) goes to the hub as a live (`mqtt`) message, with the
 * broker's `retain` flag. What it answers is what the node's status says: nothing when the pane shows
 * it, else why not (hub.take).
 */
import { validMessage, type Hub, type Taken } from '../plugin/hub.js';
import { parseTopic } from '../pscom/state.js';

/** The payload as an object (as it is, or read from JSON text or a Buffer), or null. */
export function payloadObject(payload: unknown): Record<string, unknown> | null {
  let value = payload;
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * The message with `at` (ms) given to a payload that has none: a copy whose payload is the object
 * read, `at` added. A payload with an `at` (a number or not) is left as it came.
 */
export function withTime(msg: any, nowMs: number): any {
  const payload = payloadObject(msg?.payload);
  if (!payload || payload.at !== undefined) return msg;
  return { ...msg, payload: { ...payload, at: nowMs } };
}

/** What the node's status says after a message: a key of its catalog's `status`, with what fills it. */
export interface Said { key: string; fill: 'yellow' | 'red'; params?: Record<string, string> }

/**
 * One message into the pane. `null`: nothing to say (another site's than the node's own, dropped);
 * `''`: shown, the status goes blank; else what the status says.
 */
export function takeIntoPane(hub: Hub | undefined, given: any, o: { site: string; source: string; flow?: string | null }): Said | '' | null {
  // A payload without `at` is given the time it came, on a copy (the hub's clock, else this one's)
  const msg = withTime(given, hub?.clock?.now?.() ?? Date.now());
  const message = validMessage(msg);
  if (!message) return { key: 'unreadable', fill: 'yellow' };
  if (o.site && parseTopic(message.topic)?.site !== o.site) return null;
  if (!hub) return { key: 'notLoaded', fill: 'red' };
  const sent = { topic: msg.topic, payload: msg.payload };
  const opts = { retained: msg.retain === true, source: o.source, ...(o.flow ? { flow: o.flow } : {}) };
  // Why the pane did or did not show it (an older hub only says true or false)
  if (typeof hub.take !== 'function') {
    hub.push(sent, 'mqtt', opts);
    return '';
  }
  return saidOf(hub.take(sent, 'mqtt', opts));
}

function saidOf(taken: Taken): Said | '' {
  const name = taken.ok ? taken.warning?.name ?? '' : taken.name ?? '';
  if (taken.ok) {
    const w = taken.warning;
    return w ? { key: w.reason === 'no-device' ? 'noDevice' : 'overridden', fill: 'yellow', params: { name } } : '';
  }
  const key = { 'other-site': 'otherSite', nothing: 'nothing', held: 'held', invalid: 'unreadable' }[taken.reason];
  return { key, fill: 'yellow', params: { site: taken.site ?? '', pane: taken.paneSite ?? '', name } };
}
