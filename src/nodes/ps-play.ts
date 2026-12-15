/**
 * The "ps play" node: plays a record out as messages.
 *
 * Deprecated in 0.8.0 and gone in the next version: a record is opened and played with the pane's
 * 記録 ▾, or by a message to `ps out` (`record`, `ref`, `{trial, episode}`), and its states come out
 * of `ps in`. Until then it loads and works as before, and says so once at each deploy.
 *
 * The record is the node's own (`inline`: its JSON in the node's settings) or a PS.com record
 * (`record`: `handle/name[:version]`, read through the plugin's client at the first start after a
 * deploy and kept until the next one). Its state messages go out in time, by the hub's clock: each
 * one on the node's output as `{topic, payload}` (for `mqtt out`) and to the hub as `record` (the
 * pane shows it; the stream buffer does not keep it). The node keeps its own playback, apart from
 * the pane's. A state the hub holds (its robot stopped before another, on `stopRobot`) is not sent
 * on; each start, end, stop, rewind and loop round frees the robots a play stopped, and so do a
 * start that fails and closing the node (a deploy). At a start and each loop round, the hub's checks
 * take each robot of the record where it first is. On `stopAll` the node pauses with the hub (a hit)
 * and goes on when the hub does.
 *
 * The node works on the scene of its flow tab (hub.joinFlow, 2026-12-08): each start shows that
 * tab's scene in the pane first, and its states are given to the hub with the tab, which takes them
 * only while that scene is the one shown. They go out on the output either way.
 *
 * Commands (`msg.payload`): `start` plays from the beginning (also while playing), `stop` stops
 * where it is, `rewind` stops and goes back to the beginning without sending anything; or
 * `{command, speed?, loop?}`, whose speed and loop win over the node's settings.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import { firstPlaces, type Hub } from '../plugin/hub.js';
import { recordToMessages } from '../core/stream.js';
import { createPlayer, realClock, type Player } from '../core/player.js';
import { isRecordRef, Offline, Refused, SignIn } from '../core/pscom-client.js';
import { readFileSync } from 'node:fs';
import { sendPlan } from '../pscom/record-send.js';

type Json = Record<string, any>;

interface PsPlayDef extends NodeDef {
  source?: 'inline' | 'record';
  /** The inline record: JSON text from the editor, or an object put there by the agent. */
  record?: unknown;
  ref?: string;
  loop?: boolean;
  speed?: number | string;
  /**
   * 「ペインに送信」 (2026-12-12): what of the record goes to the pane at each play. `sendPosition`:
   * the pane's scene is stood as the record (its site, robots, background and floor), as the one
   * box 「ペインに開く」 did. `sendMotion`: the pane's robots move. With the motion alone, what stands
   * in the pane stays where it stands and moves as the record's robots did (pscom/record-send.js).
   */
  sendPosition?: boolean;
  sendMotion?: boolean;
  /** Before the two boxes (0.7.0 and earlier): 「ペインに開く」. Read by `sendOf` when they are not there. */
  openInPane?: boolean;
  /** The PS.com account (a `ps account` config node): the one sign-in of this Node-RED, shown in the settings. */
  account?: string;
  /** What to do when a robot this node plays hits another (off, notify, stopRobot, stopAll); none (0.5.2): the hub's kept one. */
  collision?: string;
}

type Command = { command: 'start' | 'stop' | 'rewind' | 'resume'; speed?: unknown; loop?: unknown };

/** The status shows the count at most this often while playing. */
const STATUS_MS = 250;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const COMMANDS = new Set(['start', 'stop', 'rewind', 'resume']);

/**
 * What a node sends to the pane. One from before the two boxes had 「ペインに開く」 alone: on, the
 * position and the motion; off (or never set), the motion alone.
 */
export function sendOf(config: { sendPosition?: unknown; sendMotion?: unknown; openInPane?: unknown }): { position: boolean; motion: boolean } {
  if (typeof config.sendPosition !== 'boolean' && typeof config.sendMotion !== 'boolean') {
    return { position: config.openInPane === true, motion: true };
  }
  return { position: config.sendPosition !== false, motion: config.sendMotion !== false };
}

function commandOf(payload: unknown): Command | null {
  if (typeof payload === 'string' && COMMANDS.has(payload)) return { command: payload as Command['command'] };
  if (isObject(payload) && typeof payload.command === 'string' && COMMANDS.has(payload.command)) {
    return { command: payload.command as Command['command'], speed: payload.speed, loop: payload.loop };
  }
  return null;
}

/** An error whose message is what the status shows. */
class Shown extends Error {}

export default function psPlayNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;
  /** A status text from the node's message catalog, in the runtime's language. */
  const T = (key: string, opts?: Record<string, unknown>): string => (RED as any)._(`ps-play.status.${key}`, opts);

  function PsPlay(this: Node, config: PsPlayDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    // Going in the next version (0.8.0): the pane's 記録 ▾ and ps out take its place. Said once a deploy
    node.warn((RED as any)._('ps-play.moved'));
    const source = config.source === 'record' ? 'record' : 'inline';
    const ref = typeof config.ref === 'string' ? config.ref.trim() : '';

    /** The PS.com record, once read (a `record` source), and what PS.com said of it. */
    let fetched: Json | null = null;
    let fetchedFrom: { ref: string; version: string; latest: string; own: boolean } | null = null;
    /** Whether a play of this node is under way (for its button in the editor: start or stop). */
    let playing = false;
    /** The playback of the last start. */
    let player: Player | null = null;
    /** Every command makes the ones before it stale (a record still being read is then not played). */
    let generation = 0;
    let lastShown = -Infinity;

    // The scene of this node's flow tab (an older hub has one scene for all), and what says so to the hub
    const flow = hubOf()?.joinFlow?.((node as any).z, node.id);
    const tab: { flow?: string } = flow?.id ? { flow: flow.id } : {};

    const show = (fill: 'green' | 'grey' | 'blue' | 'yellow' | 'red', shape: 'dot' | 'ring', text: string) => node.status({ fill, shape, text });
    const count = (key: string, n: number) => T(key, { n, m: player?.count ?? 0 });

    function inlineRecord(): Json {
      const raw = config.record;
      if (isObject(raw)) return raw;
      if (typeof raw !== 'string' || raw.trim() === '') throw new Shown(T('noInline'));
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { throw new Shown(T('badInline')); }
      if (!isObject(parsed)) throw new Shown(T('badInline'));
      return parsed;
    }

    /** The record of `msg.record`: the record itself, or the path of its file on this computer. */
    function givenRecord(raw: unknown): Json {
      if (isObject(raw)) return raw;
      if (typeof raw !== 'string' || raw.trim() === '') throw new Shown(T('badMsgRecord'));
      let parsed: unknown;
      try { parsed = JSON.parse(readFileSync(raw, 'utf8')); } catch { throw new Shown(T('badMsgRecord')); }
      if (!isObject(parsed)) throw new Shown(T('badMsgRecord'));
      return parsed;
    }

    async function fetchRecord(hub: Hub): Promise<Json> {
      try {
        const got = await hub.client.openRecord(ref);
        fetchedFrom = { ref: ref.replace(/:[^:]*$/, ''), version: got.version, latest: got.latest, own: got.own };
        return got.record;
      } catch (e) {
        hub.refreshStatus?.(); // a token PS.com refused is forgotten
        // By name as well as by class: the plugin and this node are separate bundles, each with its own copy of the classes
        const refused = e instanceof Refused || (e as Error)?.name === 'Refused';
        if (e instanceof Offline || (e as Error)?.name === 'Offline') throw new Shown(T('offline'));
        if (e instanceof SignIn || (e as Error)?.name === 'SignIn') throw new Shown(T('signIn'));
        if (refused && (e as Refused).status === 404) {
          throw new Shown(T(hub.client.status().signedIn ? 'notFound' : 'notFoundSignedOut', { ref }));
        }
        // Said from the node's catalog in the runtime's language: never the plugin's Japanese sentence or PS.com's bare code
        if (refused && (e as Refused).code === 'not-a-record') throw new Shown(T('notARecord', { ref }));
        if (refused && (e as Refused).code === 'bad-name') throw new Shown(T('badRef'));
        if (refused) throw new Shown(T('refused'));
        throw e;
      }
    }

    /** Play `record` from the beginning, by the hub's clock. */
    function begin(hub: Hub, record: Json, speed: unknown, loop: boolean, given = false): void {
      const clock = hub.clock ?? realClock;
      // The scene of this node's flow tab is the one shown from here on (an older hub has one scene)
      if (flow?.id) hub.showFlow?.(flow.id);
      const send = sendOf(config);
      // The position: the pane stands as the record first, its site and robots the record's
      if (send.position && typeof hub.open === 'function') {
        // A record the message handed in (msg.record) is opened under its own name
        const file = (given && typeof record.name === 'string' && record.name) || config.name || 'ps play';
        hub.open(record, fetchedFrom && source === 'record' && !given ? { ...fetchedFrom, record } : { file, record });
      }
      // Without the position, what stands in the pane stays: each robot of the record moves one of
      // the same product there, from where that one was put. A robot of the record with none to
      // move goes on as recorded (this node's output may feed mqtt out with no pane at all)
      // With the motion not sent either, the pane has no part in it: the record goes on as it is
      let played = record;
      if (!send.position && send.motion) {
        const scene = hub.scene() as { devices?: Json[]; names?: Record<string, string> };
        const nameOf = new Map(Object.entries(scene.names ?? {}).map(([name, id]) => [id, name]));
        const placed = (scene.devices ?? []).filter((d) => typeof d?.product === 'string')
          .map((d) => ({ id: d.id, name: nameOf.get(d.id) ?? d.id, product: d.product, pose: d.pose }));
        played = sendPlan(record, placed, { position: false, motion: true, keepUnmatched: true }).record as Json;
      }
      const { messages } = recordToMessages(played, { site: hub.scene().site });
      // Where each robot this play moves first is: the hub's checks take it there at each beginning
      const starts = firstPlaces(messages);
      // The motion not sent to the pane: nothing there plays, moves or is held; the output flows
      const toPane = send.motion;
      // An older hub has neither playStarted nor pushPlayed: it is pushed and sent on as before
      if (toPane) hub.playStarted?.(starts, tab);
      player = createPlayer({
        messages,
        clock,
        speed,
        loop,
        onMessage: ({ topic, payload }, sent) => {
          const { held } = !toPane
            ? { held: false }
            : hub.pushPlayed
              ? hub.pushPlayed({ topic, payload: structuredClone(payload) }, { source: node.id, ...tab })
              : (hub.push({ topic, payload: structuredClone(payload) }, 'record'), { held: false });
          if (!held) node.send({ topic, payload: structuredClone(payload) });
          if (!player?.paused() && sent < messages.length && clock.now() - lastShown >= STATUS_MS) {
            lastShown = clock.now();
            show('green', 'dot', count('playing', sent));
          }
        },
        // A round begins the play again, an end ends it: the robots this play stopped are free again
        // (an older hub has no playStarted or playEnded)
        onRound: () => { if (toPane) hub.playStarted?.(starts, tab); },
        onEnd: () => {
          playing = false;
          if (toPane) hub.playEnded?.(tab);
          show('green', 'ring', count('ended', messages.length));
        },
      });
      if (!messages.length) {
        show('yellow', 'ring', T('empty'));
        return;
      }
      lastShown = -Infinity;
      playing = true;
      player.start();
    }

    node.on('input', (msg: any, _send: unknown, done: (err?: Error) => void) => {
      const hub = hubOf();
      if (!hub) {
        show('red', 'ring', T('notLoaded'));
        done();
        return;
      }
      // msg.record: a record handed in by the message, played in place of the node's own (an episode of a
      // trial from `ps trial`, a record a flow made). With it, a payload that is no command starts the play
      const handed = msg.record !== undefined && msg.record !== null;
      const command = commandOf(msg.payload) ?? (handed ? { command: 'start' as const } : null);
      if (!command) {
        node.warn(T('badCommand'));
        done();
        return;
      }
      // Go on after a hit paused every play (the node's button while paused): nothing else changes
      if (command.command === 'resume') {
        hub.resume?.();
        done();
        return;
      }
      generation += 1;
      const played = player !== null;
      player?.stop();
      playing = false;
      if (command.command !== 'start') hub.playEnded?.(tab);
      if (command.command === 'stop') {
        if (player?.count) show('grey', 'ring', count('stopped', player.sent()));
        done();
        return;
      }
      if (command.command === 'rewind') {
        if (player?.count) show('grey', 'ring', count('rewound', 0));
        done();
        return;
      }
      const speed = command.speed ?? config.speed;
      const loop = typeof command.loop === 'boolean' ? command.loop : config.loop === true;
      const failed = (e: unknown) => {
        // The last play was stopped and nothing begins: the robots it stopped are free, its pause ends
        if (played) hub.playEnded?.(tab);
        show('red', 'ring', e instanceof Shown ? e.message : String((e as Error)?.message ?? e));
        done(e instanceof Error ? e : new Error(String(e)));
      };
      if (handed) {
        try { begin(hub, givenRecord(msg.record), speed, loop, true); } catch (e) { failed(e); return; }
        done();
        return;
      }
      if (source === 'inline' || fetched) {
        try { begin(hub, fetched ?? inlineRecord(), speed, loop); } catch (e) { failed(e); return; }
        done();
        return;
      }
      if (!ref) { failed(new Shown(T('noRef'))); return; }
      if (!isRecordRef(ref)) { failed(new Shown(T('badRef'))); return; }
      const mine = generation;
      show('blue', 'ring', T('fetching'));
      fetchRecord(hub)
        .then((record) => {
          fetched = record;
          if (mine === generation) begin(hub, record, speed, loop);
          done();
        })
        .catch((e) => {
          if (mine === generation) failed(e);
          else done();
        });
    });

    // What to do when a robot this node plays hits another (an older hub has one setting for all)
    const collision = hubOf()?.useCollisionMode?.(node.id, config.collision, 'play');

    // A stopAll hit pauses every play, this node's too, until the hub goes on (an older hub has no onPause)
    const stopHearing = hubOf()?.onPause?.((paused) => {
      if (!player) return;
      if (paused) {
        player.pause();
        if (player.paused()) show('yellow', 'ring', T('paused'));
      } else if (player.paused()) {
        player.resume();
        // Going on may stop another robot at once: the hub paused it again and the status says so
        if (!player.paused() && player.sent() < player.count) show('green', 'dot', count('playing', player.sent()));
      }
    });

    // Listed for its button in the editor (plays/command), which starts and stops it as a start or stop message does
    const unlist = hubOf()?.registerPlay?.(node.id, {
      label: () => config.name || (source === 'record' && ref ? ref : 'ps play'),
      playing: () => playing,
      command: (command) => { node.receive({ payload: command }); },
    });

    node.on('close', () => {
      unlist?.();
      flow?.leave();
      collision?.release();
      generation += 1;
      // A deploy or a removal ends the play: the robots it stopped are free, its pause ends
      if (player) {
        player.stop();
        hubOf()?.playEnded?.(tab);
      }
      stopHearing?.();
    });
  }
  RED.nodes.registerType('ps play', PsPlay);
}
