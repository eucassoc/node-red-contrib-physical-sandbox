/**
 * The names of a record saved without anybody typing a catalog name, as PS.com names them.
 *
 * A record has two names. The one people read (`record.name`) is free: spaces, any letters.
 * The catalog name is the one in the address (`handle/name`): PS.com never asks for it and makes
 * `rec-<id>` from the app-side id `r-<ms>-<six of a-z0-9>` (its record-item-name.js and
 * library.js newId). The same is made here, so a record saved from Node-RED is named as one
 * saved in PS.com.
 */

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** `rec-r-<ms>-<six of a-z0-9>`: a catalog name for a new record. */
export function autoCatalogName(at: number, random: () => number = Math.random): string {
  let suffix = '';
  for (let i = 0; i < 6; i += 1) suffix += ID_CHARS[Math.floor(random() * ID_CHARS.length) % ID_CHARS.length];
  return `rec-r-${Math.round(at)}-${suffix}`;
}

/** The name people typed: trimmed, at most 80 characters; undefined when there is none. */
export function cleanTitle(typed: unknown): string | undefined {
  if (typeof typed !== 'string') return undefined;
  const words = typed.trim().slice(0, 80).trim();
  return words || undefined;
}

/**
 * The name of a record nobody named: the time and the first robot ("12/09 10:05 g1", "+2" for two
 * more). Numbers and the product's own name only, so it reads the same in every language.
 */
export function autoTitle(at: number, devices: ReadonlyArray<{ product?: unknown }>): string {
  const time = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${pad(time.getMonth() + 1)}/${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
  const robots = devices.map((d) => (typeof d.product === 'string' ? d.product.split(':')[0].split('/').pop() ?? '' : '')).filter(Boolean);
  if (!robots.length) return stamp;
  return `${stamp} ${robots[0]}${robots.length > 1 ? ` +${robots.length - 1}` : ''}`;
}
