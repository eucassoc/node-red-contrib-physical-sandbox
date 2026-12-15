/**
 * The "ps frames" node (2026-12-12): the pane's picture (the background with the robots drawn over
 * it, a camera's too) flows into the flow, as JPEG pictures. PS.com's 「この絵を配る」 serves the
 * same picture as a camera; here it becomes messages instead.
 *
 * While one is deployed, the hub tells the panes (status `feed`) and their bar shows the button
 * 「この映像をフローに流す」. Only while the person has pressed it, and the pane is shown, does the
 * pane draw its picture at the node's rate (`fps`, 2 by default, at most 15) and size (`maxSide`
 * pixels on the longest side, 960 by default) and send it to this Node-RED (routes.ts frames/feed).
 * The hub hands each picture to every ps frames node, no sooner than the node's own rate. The
 * picture goes nowhere else: not to PS.com, not to another Node-RED.
 *
 * Each picture goes out as `msg.payload` (a Buffer, image/jpeg), `msg.topic` `ps/<site>/frame`
 * (the site of the scene shown), `msg.tab` (the pane's tab shown, 2026-12-15), `msg.width` and
 * `msg.height` (pixels) and `msg.at` (when it came,
 * the hub's clock in ms). The status says whether pictures are coming.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import type { Hub } from '../plugin/hub.js';
import { feedSettings } from '../core/frames.js';

interface PsFramesDef extends NodeDef { fps?: unknown; maxSide?: unknown }

/** How long without a picture before the status says none is coming. */
const QUIET_MS = 3000;

export default function psFramesNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;
  const T = (key: string, opts?: Record<string, unknown>): string => (RED as any)._(`ps-frames.status.${key}`, opts);

  function PsFrames(this: Node, config: PsFramesDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    const hub = hubOf();
    // An older plugin has no useFeed
    if (!hub?.useFeed) {
      node.status({ fill: 'red', shape: 'ring', text: T('notLoaded') });
      return;
    }
    const settings = feedSettings(config.fps, config.maxSide);
    let lastAt = 0;
    let coming = false;
    const waiting = () => node.status({ fill: 'grey', shape: 'ring', text: T('waiting') });
    waiting();
    const stop = hub.useFeed(node.id, settings, (frame) => {
      lastAt = Date.now();
      if (!coming) {
        coming = true;
        node.status({ fill: 'green', shape: 'dot', text: T('coming', { fps: settings.fps }) });
      }
      node.send({ topic: `ps/${frame.site}/frame`, payload: Buffer.from(frame.jpeg), tab: frame.tab, width: frame.width, height: frame.height, at: frame.at });
    });
    const quiet = setInterval(() => {
      if (coming && Date.now() - lastAt > QUIET_MS) { coming = false; waiting(); }
    }, 1000);
    quiet.unref?.();
    node.on('close', () => { clearInterval(quiet); stop(); });
  }
  RED.nodes.registerType('ps frames', PsFrames);
}
