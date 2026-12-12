// The name a robot is listed by in the pane follows the pane's language (PS.com's productName):
// the catalog's display name in that language, else the label the list gave it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { machineRows, nameIn } from '../src/pane/place-ui.js';

test('a row keeps the display names by language, and is named in the language asked for', () => {
  const [so101, crate, local] = machineRows({ machines: [
    { ref: 'physical-sandbox/so101:1', label: 'SO-101（卓上の腕）', source: 'catalog', kind: 'machine', display: { ja: 'SO-101（卓上の腕）', en: 'SO-101 (desktop arm)', zz: 7 } },
    { ref: 'physical-sandbox/crate:1', label: 'Crate', source: 'catalog', kind: 'object', display: { en: 'Crate' } },
    { ref: 'myarm', label: 'myarm name', source: 'local', kind: 'machine' },
  ] });
  assert.deepEqual(so101!.display, { ja: 'SO-101（卓上の腕）', en: 'SO-101 (desktop arm)' });
  assert.deepEqual([nameIn(so101!, 'en'), nameIn(so101!, 'ja')], ['SO-101 (desktop arm)', 'SO-101（卓上の腕）']);
  // one language only: that one in both
  assert.deepEqual([nameIn(crate!, 'en'), nameIn(crate!, 'ja')], ['Crate', 'Crate']);
  // no display names (a local folder): its label
  assert.equal(local!.display, undefined);
  assert.deepEqual([nameIn(local!, 'en'), nameIn(local!, 'ja')], ['myarm name', 'myarm name']);
});
