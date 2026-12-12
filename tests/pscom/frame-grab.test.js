import test from 'node:test';
import assert from 'node:assert/strict';
import { frameReady, createFrameGrab } from '../../src/pscom/frame-grab.js';

test('a video has a frame to read only once one is decoded (readyState 2 or more)', () => {
  // HAVE_METADATA: the size is known, nothing is drawn yet
  assert.equal(frameReady({ readyState: 1, videoWidth: 1280 }), false);
  assert.equal(frameReady({ readyState: 0 }), false);
  assert.equal(frameReady({ readyState: 2 }), true);
  assert.equal(frameReady({ readyState: 4 }), true);
});

test('a still has a frame once it has loaded; anything else is taken as drawable', () => {
  assert.equal(frameReady({ complete: false, naturalWidth: 0 }), false);
  assert.equal(frameReady({ complete: true, naturalWidth: 0 }), false);
  assert.equal(frameReady({ complete: true, naturalWidth: 800 }), true);
  assert.equal(frameReady({}), true);
  assert.equal(frameReady(null), false);
});

test('grab gives nothing for a video that has not decoded a frame', () => {
  assert.equal(createFrameGrab().grab({ readyState: 1 }, 1280, 720), null);
});
