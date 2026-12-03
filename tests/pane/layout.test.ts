// The pane's layout (src/pane/index.html): from 300px wide the picture is on the left and the
// controls on the right, and the controls' column never takes more than its share of a narrow pane.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'pane', 'index.html'), 'utf8');

/** The rules inside `@media (min-width: Npx) { ... }`, by N. */
function mediaBlocks(text: string): Map<number, string> {
  const found = new Map<number, string>();
  const re = /@media\s*\(min-width:\s*(\d+)px\)\s*\{/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 1;
    let i = re.lastIndex;
    while (depth > 0 && i < text.length) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') depth -= 1;
      i += 1;
    }
    found.set(Number(m[1]), text.slice(re.lastIndex, i - 1));
  }
  return found;
}

test('the picture goes to the left of the controls from 300px wide', () => {
  const blocks = mediaBlocks(html);
  assert.deepEqual([...blocks.keys()], [300]);
  assert.match(blocks.get(300)!, /body\s*\{[^}]*flex-direction:\s*row/);
});

test('the controls column is 340px at most, and less than half of a narrow pane', () => {
  const side = /#ps-side\s*\{([^}]*)\}/.exec(mediaBlocks(html).get(300)!)?.[1] ?? '';
  assert.match(side, /width:\s*min\(340px,\s*45%\)/);
  assert.match(side, /flex:\s*none/);
});
