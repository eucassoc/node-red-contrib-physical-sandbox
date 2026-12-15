/**
 * The "ps trial" node (2026-12-12): runs a trial of a simulated field on this computer and sends
 * each episode into the flow as it ends.
 *
 * The physics is psbx's (`psbx sim trial run`, Python and MuJoCo): this node only starts it as a
 * child process and reads what it prints. Node-RED has no MuJoCo of its own, and PS.com none at all;
 * a trial runs where psbx is installed (`pip install 'physical-sandbox[sim]'`).
 *
 * `msg.payload` `start` begins a trial (an object may give `episodes`, `seed`, `vary`, `policy`,
 * `field` and `task` for this one start), `stop` ends it. Each start writes a new folder,
 * `<out folder>/<name>-<date>-<time>`.
 *
 * Output 1, once per episode: `msg.payload` is the episode's line (`episode`, `seed`, `start`,
 * `result` success | fail | unknown, `reason`, `durationS`, `events`), `msg.record` the path of its
 * recording — wire it to `ps play` to send that episode to the pane. Output 2, at the end: the
 * count (`episodes`, `success`, `fail`, `unknown`, `out`).
 *
 * Nothing leaves this computer: no picture is made, and the records are files in the folder.
 *
 * While deployed the node tells the hub its out folder (hub.useTrialFolder), so the pane lists the
 * episodes of the trials there and opens them (`GET trials`, 2026-12-15).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { Node, NodeAPI, NodeDef } from 'node-red';
import type { Hub } from '../plugin/hub.js';

interface PsTrialDef extends NodeDef {
  field?: unknown; policy?: unknown; episodes?: unknown; seed?: unknown; vary?: unknown; task?: unknown;
  outDir?: unknown; command?: unknown;
}
type Json = Record<string, any>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The arguments of `psbx` for a trial: the node's settings, with what the message gives winning.
 * Throws an Error naming the setting that cannot be used.
 */
export function trialArgs(config: Json, over: Json, out: string): string[] {
  const pick = (key: string) => (over[key] !== undefined && over[key] !== null && over[key] !== '' ? over[key] : config[key]);
  const whole = (key: string, least: number) => {
    const n = Number(pick(key));
    if (!Number.isInteger(n) || n < least) throw new Error(`${key} must be a whole number of ${least} or more`);
    return String(n);
  };
  const args = ['sim', 'trial', 'run', '--json', '--field', text(pick('field')) || 'cell', '--policy', text(pick('policy')) || 'pose',
    '--episodes', whole('episodes', 1), '--seed', whole('seed', 0), '--out', out];
  const vary = pick('vary');
  if (isObject(vary)) args.push('--vary', JSON.stringify(vary));
  else if (text(vary)) {
    try { if (!isObject(JSON.parse(text(vary)))) throw new Error('not an object'); } catch { throw new Error('vary must be JSON such as {"box-1": {"dx": [0, 0.02]}}'); }
    args.push('--vary', text(vary));
  }
  if (text(pick('task'))) args.push('--task', text(pick('task')));
  return args;
}

/** `20261212-153007`: the start of a trial, in the folder's name. */
function stamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

export default function psTrialNode(RED: NodeAPI): void {
  const T = (key: string, opts?: Record<string, unknown>): string => (RED as any)._(`ps-trial.status.${key}`, opts);
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;

  function PsTrial(this: Node, config: PsTrialDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    let child: ChildProcess | null = null;
    let stopped = false;
    const userDir = (RED.settings as any).userDir || process.cwd();
    const folder = text(config.outDir) || join(userDir, 'physical-sandbox', 'trials');
    const unlist = hubOf()?.useTrialFolder?.(node.id, folder);

    const show = (fill: 'green' | 'grey' | 'blue' | 'red', shape: 'dot' | 'ring', words: string) => node.status({ fill, shape, text: words });

    function start(over: Json, done: (err?: Error) => void): void {
      const name = (text(over.name) || text(config.name) || 'trial').replace(/[^\w.-]+/g, '-');
      const out = join(folder, `${name}-${stamp(new Date())}`);
      let args: string[];
      try { args = trialArgs(config as Json, over, out); } catch (e) {
        show('red', 'ring', (e as Error).message);
        done(e as Error);
        return;
      }
      const total = Number(args[args.indexOf('--episodes') + 1]);
      let seen = 0;
      let good = 0;
      let rest = '';
      let said = '';
      let summary: Json | null = null;
      let unstarted = false; // psbx could not be started: 'error' says it, 'close' has nothing to add
      stopped = false;
      show('blue', 'dot', T('starting'));
      const run = spawn(text(config.command) || 'psbx', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      child = run;
      run.stdout!.setEncoding('utf8');
      run.stderr!.setEncoding('utf8');
      run.stdout!.on('data', (chunk: string) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop() ?? '';
        for (const line of lines) {
          let got: unknown;
          try { got = JSON.parse(line); } catch { continue; } // not a line of the trial (a library's own words)
          if (!isObject(got)) continue;
          if (isObject(got.summary)) { summary = got.summary; continue; }
          if (typeof got.episode !== 'number') continue;
          seen += 1;
          if (got.result === 'success') good += 1;
          show('blue', 'dot', T('running', { n: seen, m: total, good }));
          node.send([{ topic: 'trial/episode', payload: got, record: typeof got.record === 'string' ? join(out, got.record) : undefined }, null]);
        }
      });
      // psbx says what is wrong on its last line of stderr (`psbx: ...`)
      run.stderr!.on('data', (chunk: string) => { said = (said + chunk).slice(-4000); });
      run.on('error', (e: NodeJS.ErrnoException) => {
        if (child === run) child = null;
        unstarted = true;
        const words = e.code === 'ENOENT' ? T('noPsbx') : String(e.message);
        show('red', 'ring', words);
        node.warn(words);
      });
      run.on('close', (code) => {
        if (child === run) child = null;
        if (stopped) { show('grey', 'ring', T('stopped', { n: seen })); return; }
        if (code === 0 && summary) {
          show('green', 'ring', T('ended', { n: summary.episodes, good: summary.success, bad: summary.fail, unknown: summary.unknown }));
          node.send([null, { topic: 'trial/summary', payload: summary }]);
          return;
        }
        if (unstarted) return;
        const last = said.trim().split('\n').filter((l) => l.startsWith('psbx')).pop() ?? said.trim().split('\n').pop() ?? '';
        const words = last || T('failed', { code });
        show('red', 'ring', words);
        node.warn(words);
      });
      done();
    }

    node.on('input', (msg: any, _send: unknown, done: (err?: Error) => void) => {
      const payload = msg.payload;
      const command = typeof payload === 'string' ? payload : isObject(payload) && typeof payload.command === 'string' ? payload.command : null;
      if (command === 'stop') {
        if (child) { stopped = true; child.kill(); }
        done();
        return;
      }
      if (command !== 'start') {
        node.warn(T('badCommand'));
        done();
        return;
      }
      if (child) {
        node.warn(T('busy'));
        done();
        return;
      }
      start(isObject(payload) ? payload : {}, done);
    });

    node.on('close', () => {
      unlist?.();
      if (child) { stopped = true; child.kill(); }
    });
  }

  RED.nodes.registerType('ps trial', PsTrial as any);
}
