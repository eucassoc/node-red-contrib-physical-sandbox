// Copied from app/src/place-menu.js of ps-com (commit 28cd51f).
// Copied 2026-12-14, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * **「配置」 as a menu of two steps** (2026-12-14, the owner: the lists first, then what each holds;
 * a browser's own select can only head its options, never nest them). 「配置…」 opens the lists;
 * one chosen opens its items under 「← リスト」; an item chosen is handed to `onPick` and the menu
 * closes. With one list, its items come at once. The same part on PS.com's PC bar and in the
 * Node-RED pane (copied to its src/pscom/), as AR's Place menu (menus.js) does it on a panel.
 *
 * placeMenuRows is pure; mountPlaceMenu touches the DOM only (no three).
 */

/**
 * The rows the menu shows. `groups` are `[{ label, items: [{ id, label }] }]` in order; `level` is
 * the index of the list opened, or null for the lists.
 */
export function placeMenuRows(groups, { level = null, words }) {
  const lists = Array.isArray(groups) ? groups : [];
  if (lists.length === 0) return [];
  const itemsOf = (group) => [
    { kind: 'heading', label: group.label },
    ...group.items.map((item) => ({ kind: 'item', label: item.label, id: item.id })),
  ];
  if (lists.length === 1) return itemsOf(lists[0]);
  if (level === null || !lists[level]) {
    return lists.map((group, index) => ({ kind: 'list', label: group.label, count: group.items.length, index }));
  }
  return [{ kind: 'back', label: words.back }, ...itemsOf(lists[level])];
}

/**
 * The menu under `button` (a panel laid after it, in the same box). `groupsOf()` gives the groups
 * when it opens; `onPick(id)` hears an item chosen. Pressing outside, or Escape, closes it.
 *
 * @returns {{ refresh(): void, close(): void, isOpen(): boolean, panel: HTMLElement }}
 */
export function mountPlaceMenu({ button, groupsOf, onPick, words, doc = globalThis.document }) {
  const panel = doc.createElement('div');
  panel.className = 'place-menu';
  panel.setAttribute('role', 'menu');
  panel.hidden = true;
  button.after(panel);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  let level = null;

  function draw() {
    const rows = placeMenuRows(groupsOf(), { level, words: words() });
    panel.replaceChildren(...rows.map((row) => {
      if (row.kind === 'heading') {
        const heading = doc.createElement('div');
        heading.className = 'place-menu-heading';
        heading.textContent = row.label;
        return heading;
      }
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = `place-menu-${row.kind}`;
      item.setAttribute('role', 'menuitem');
      item.textContent = row.kind === 'list' ? `${row.label}（${row.count}）` : row.label;
      item.addEventListener('click', (event) => {
        event.stopPropagation();
        if (row.kind === 'list') { level = row.index; draw(); }
        else if (row.kind === 'back') { level = null; draw(); }
        else { close(); onPick(row.id); }
      });
      return item;
    }));
    if (rows.length === 0) {
      const none = doc.createElement('div');
      none.className = 'place-menu-heading';
      none.textContent = words().none;
      panel.append(none);
    }
  }

  function open() {
    level = null;
    draw();
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  }

  function close() {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }

  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (panel.hidden) open(); else close();
  });
  doc.addEventListener('pointerdown', (event) => {
    if (!panel.hidden && !panel.contains(event.target) && event.target !== button) close();
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) close();
  });

  return {
    refresh() { if (!panel.hidden) draw(); },
    close,
    isOpen: () => !panel.hidden,
    panel,
  };
}
