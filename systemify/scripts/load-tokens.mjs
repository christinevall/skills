/**
 * load-tokens.mjs: reads the token source and returns it as one object.
 *
 * The source is a folder (default `tokens/`), one file per job:
 *   config.json            settings (CSS prefix, contrast extras); no tokens
 *   primitive.json         tier 1: the raw palette and scales
 *   semantic/*.json        tier 2: what a value is for, one file per category
 *   component.json         tier 3: one component's own values
 * Aliases like "{primitive.color.neutral.800}" work across files because the
 * files are merged before they are resolved. A single .json file also works.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

function merge(target, extra, where) {
  for (const [key, value] of Object.entries(extra)) {
    if (key.startsWith('$') || typeof value !== 'object' || value === null) { target[key] ??= value; continue; }
    if (!(key in target)) target[key] = {};
    else if ('$value' in value || '$value' in target[key]) throw new Error(`Token defined twice: ${key} (in ${where})`);
    merge(target[key], value, where);
  }
}

export function loadTokens(path) {
  if (!statSync(path).isDirectory()) return read(path);
  const files = ['config.json', 'primitive.json'];
  const semantic = join(path, 'semantic');
  if (existsSync(semantic)) files.push(...readdirSync(semantic).filter((f) => f.endsWith('.json')).sort().map((f) => join('semantic', f)));
  files.push('component.json');
  const out = {};
  for (const f of files) if (existsSync(join(path, f))) merge(out, read(join(path, f)), f);
  return out;
}
