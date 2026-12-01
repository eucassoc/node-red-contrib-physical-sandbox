// Playing state messages in time: tests for src/core/player.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlayer } from '../src/core/player.js';
import type { Message } from '../src/core/stream.js';
import { fakeClock } from './helpers/fake-red.js';

const four = (): Message[] => [0, 100, 200, 300].map((at) => ({
  topic: 'ps/local/a/state', payload: { at, position: [at / 1000, 0] }, at,
} as unknown as Message));

function playerOf(clock: ReturnType<typeof fakeClock>) {
  const sent: Array<{ topic: string; payload: any }> = [];
  let ended = 0;
  const player = createPlayer({
    messages: four(), clock,
    onMessage: (m) => { sent.push(m); },
    onEnd: () => { ended += 1; },
  });
  return { player, sent, ended: () => ended };
}

test('a paused player sends nothing, and goes on from where it was', () => {
  const clock = fakeClock();
  const begin = clock.now();
  const { player, sent, ended } = playerOf(clock);
  player.start();
  clock.advance(150);
  assert.equal(sent.length, 2);
  player.pause();
  assert.equal(player.paused(), true);
  clock.advance(1000);
  assert.equal(sent.length, 2);
  assert.equal(player.t(), 0.15);
  player.resume();
  assert.equal(player.paused(), false);
  clock.advance(50);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].payload.at, begin + 200 + 1000);
  assert.equal(ended(), 0);
  clock.advance(100);
  assert.equal(sent.length, 4);
  assert.equal(ended(), 1);
});

test('start() while paused plays from the beginning', () => {
  const clock = fakeClock();
  const { player, sent } = playerOf(clock);
  player.start();
  clock.advance(150);
  player.pause();
  clock.advance(1000);
  player.start();
  assert.equal(player.paused(), false);
  assert.equal(sent.length, 3); // the message at 0 of the new round goes at once
  assert.equal(sent[2].payload.at, clock.now());
  clock.advance(300);
  assert.equal(sent.length, 6);
});
