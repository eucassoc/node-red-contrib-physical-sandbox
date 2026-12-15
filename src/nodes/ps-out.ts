/**
 * The "ps out" node: into the pane, the end of a flow as Node-RED's `mqtt out` is. It has no
 * output: what the pane gives out comes out of `ps in`.
 *
 * MQTT's messages: each `ps/<site>/<id>/<kind>` message goes to the hub as a live (`mqtt`) message
 * (to-pane.ts: `at` given when there is none, the broker's `retain` flag). The status says why the
 * pane did not show one (another site's, nothing to move, a stopped robot, no robot of that name, a
 * play writing over it) and goes blank with the next one it shows; unreadable messages turn it
 * yellow, never thrown. It takes every site's messages: the node has no site of its own (2026-12-15;
 * a `site` an older flow kept is not read), a flow takes one site's by `mqtt in`'s topic, and the hub
 * shows only the shown scene's site's (the others it tells the pane of, in its status' `otherSite`).
 * What to do when its robots hit is the pane's one 衝突時 (hub.useLiveSource); a message whose
 * `topic` is `release` lets the robots it stopped go on.
 *
 * A record: a message carrying `record` (the record, or the path of its file, as `ps trial` hands it
 * on), `ref` (a PS.com record, `handle/name[:version]`) or `trial` and `episode` (an episode of a
 * trial run on this computer), at its top or under `payload`, is opened and played in the pane as
 * the pane's 記録 ▾ does (actions.play), its flow tab's scene shown first. `loop`, `speed`,
 * `position` and `motion` go with it (the position and the motion are sent unless false).
 *
 * The node works on the scene of the pane's tab it names (`tab`, hub.joinTab, 2026-12-15; none named:
 * the leftmost), as `ps in` does. Its tab removed, nothing is taken and it says so in red.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Hub } from '../plugin/hub.js';
import type { Actions } from '../plugin/actions.js';
import { PLAIN } from '../plugin/actions.js';
import { parseTopic } from '../pscom/state.js';
import { takeIntoPane } from './to-pane.js';

type Json = Record<string, any>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What of `from` asks for a play: a record, a PS.com ref, or an episode of a trial; null when nothing does. */
function playAsked(from: unknown): Json | null {
  if (!isObject(from)) return null;
  if (from.record !== undefined && from.record !== null) return { record: from.record };
  if (typeof from.ref === 'string' && from.ref.trim() !== '') return { ref: from.ref.trim() };
  if (from.trial !== undefined && from.episode !== undefined) return { trial: from.trial, episode: from.episode };
  return null;
}

/** An error whose message is a key of the node's `status`. */
class Shown extends Error {
  constructor(readonly key: string, readonly params: Record<string, string> = {}) { super(key); }
}

/**
 * A refusal of actions.play (an `Answer`: from the plugin's own bundle, so known by its `reason` and
 * `words`) as one of the node's own statuses, in the runtime's language.
 */
function refusalKey(e: any, ref: string): Shown | null {
  if (!e || typeof e.reason !== 'string' || !e.words) return null;
  if (e.words.ja === PLAIN.noEpisode.ja) return new Shown('noEpisode');
  const key = ({
    'no-record': 'noRecord', offline: 'offline', 'sign-in': 'signIn', 'not-found': 'notFound',
    'not-a-record': 'notARecord', 'bad-name': 'badRef', 'bad-ref': 'badRef',
  } as Record<string, string>)[e.reason] ?? 'refused';
  return new Shown(key, { ref });
}

export default function psOutNode(RED: NodeAPI): void {
  const plugin = (): { hub?: Hub; actions?: Actions } | undefined => (RED as any).plugins?.get?.('physical-sandbox');
  const hubOf = (): Hub | undefined => plugin()?.hub;
  const T = (key: string, params?: Record<string, unknown>): string => (RED as any)._(`ps-out.status.${key}`, params);

  function PsOut(this: Node, config: NodeDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    /** What the status says now: cleared only when it said something. */
    let saying = '';
    function say(text: string, fill: 'yellow' | 'red' | 'green' = 'yellow', shape: 'ring' | 'dot' = 'ring'): void {
      const key = `${fill}/${shape}/${text}`;
      if (key === saying) return;
      saying = text ? key : '';
      node.status(text ? { fill, shape, text } : {});
    }

    // The scene of the pane's tab this node names (an older hub has one scene for all), and its robots under the pane's 衝突時
    const tab = hubOf()?.joinTab?.((config as any).tab, node.id);
    const live = hubOf()?.useLiveSource?.(node.id);
    node.on('close', () => { live?.release(); tab?.leave(); });
    // Said at once too, apart from `say`, so the first message it holds back says it again
    if (tab && tab.id() === null) node.status({ fill: 'red', shape: 'ring', text: T('noTab') });

    /** The record of `msg.record`: the record itself, or the path of its file on this computer, and its name. */
    function givenRecord(raw: unknown): { record: Json; file: string } {
      if (isObject(raw)) return { record: raw, file: typeof raw.name === 'string' && raw.name ? raw.name : config.name || 'ps out' };
      if (typeof raw !== 'string' || raw.trim() === '') throw new Shown('badRecord');
      let parsed: unknown;
      try { parsed = JSON.parse(readFileSync(raw, 'utf8')); } catch { throw new Shown('badRecord'); }
      if (!isObject(parsed)) throw new Shown('badRecord');
      return { record: parsed, file: typeof parsed.name === 'string' && parsed.name ? parsed.name : basename(raw) };
    }

    async function play(asked: Json, from: Json, msg: Json): Promise<void> {
      const actions = plugin()?.actions;
      const hub = hubOf();
      if (!actions?.play || !hub) throw new Shown('notLoaded');
      const body: Json = 'record' in asked ? givenRecord(asked.record) : { ...asked };
      for (const key of ['loop', 'speed'] as const) {
        const value = from[key] ?? msg[key];
        if (value !== undefined) body[key] = value;
      }
      for (const key of ['position', 'motion'] as const) body[key] = (from[key] ?? msg[key]) !== false;
      // The scene of this node's tab is the one played into (an older hub has one scene)
      if (tab) {
        const id = tab.id();
        if (id === null) throw new Shown('noTab');
        hub.showTab?.(id);
      }
      let answer: { source: string };
      try {
        answer = await actions.play(body);
      } catch (e) {
        throw refusalKey(e, typeof asked.ref === 'string' ? asked.ref : '') ?? e;
      }
      say(T('playing', { source: answer.source }), 'green', 'dot');
    }

    node.on('input', (msg: any, _send: unknown, done: (err?: Error) => void) => {
      // `release`: the robots this node's stops hold go on (the flow stopped the real ones and lets them go)
      if (msg?.topic === 'release') {
        hubOf()?.releaseStopsOf?.(node.id);
        done();
        return;
      }
      // A record to play: at the message's top, or under a payload whose topic is not MQTT's
      const top = playAsked(msg);
      const under = top || parseTopic(msg?.topic) ? null : playAsked(msg?.payload);
      if (top || under) {
        play((top ?? under)!, top ? msg : msg.payload, msg).then(() => done(), (e) => {
          say(e instanceof Shown ? T(e.key, e.params) : String((e as Error)?.message ?? e), 'red');
          done(e instanceof Error ? e : new Error(String(e)));
        });
        return;
      }
      const said = takeIntoPane(hubOf(), msg, { source: node.id, ...(tab ? { tab: tab.id() } : {}) });
      say(said === '' ? '' : T(said.key, said.params), said === '' ? 'yellow' : said.fill);
      done();
    });
  }
  RED.nodes.registerType('ps out', PsOut);
}
