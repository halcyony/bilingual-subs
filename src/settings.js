import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { baseOf } from './aiostreams.js';
import { config } from './config.js';

// Options the settings page can change while the server runs. The environment
// is the default; a changed value is saved in logs/settings.json and wins until
// it is reset. `key` is the path in `config`. One line per option.
export const OPTIONS = [
  { key: 'largeChinese', label: 'Large Chinese entry', kind: 'bool', help: 'A first subtitle choice with bigger Chinese text.' },
  { key: 'nextEntry', label: 'Try next entry', kind: 'bool', help: 'The "wrong subtitle? try next" choice.' },
  { key: 'soundTags', label: 'Sound descriptions', kind: 'bool', help: 'Keep "[door slams]" and speaker names in the English line.' },
  { key: 'fillGaps', label: 'Fill gaps', kind: 'bool', help: 'Fill lines missing Chinese from a second Chinese file.' },
  { key: 'toSimplified', label: 'Convert to Simplified', kind: 'bool', help: 'Show Traditional Chinese as Simplified.' },
  { key: 'cleanLines', label: 'Remove adverts and credits', kind: 'bool', help: 'Also repairs punctuation and stray codes in the Chinese.' },
  { key: 'easyReading', label: 'Easier reading', kind: 'bool', help: 'Short lines stay on screen a little longer when nothing follows, and tiny gaps are closed.' },
  { key: 'entryTraditional', label: 'Traditional Chinese entry', kind: 'bool', help: 'An extra subtitle choice.' },
  { key: 'entryPinyin', label: 'Pinyin entry', kind: 'bool', help: 'An extra choice with pinyin above the Chinese.' },
  { key: 'entryJyutping', label: 'Jyutping entry', kind: 'bool', help: 'An extra choice with the Cantonese reading of the written Chinese.' },
  { key: 'idiomNotes', label: 'Idiom meanings', kind: 'bool', help: 'A short English meaning under idioms, in the pinyin and Jyutping entries.' },
  { key: 'consistentNames', label: 'Consistent character names', kind: 'bool', help: 'One Chinese name per character. Needs the Anthropic key; counts toward the monthly limit.' },
  { key: 'sameSource', label: 'Same source through a season', kind: 'bool', help: 'Among about equal files, keep the one used for earlier episodes.' },
  { key: 'aiostreamsUrl', label: 'Real names from AIOStreams', kind: 'link', help: 'For scrambled file names: asks your AIOStreams which release the file is, so the timing is not a guess.' },
  { key: 'notifyUrl', label: 'Phone alerts', kind: 'alerts', help: 'A message when a title you played finally gets a human Chinese subtitle. Uses the free ntfy app.' },
  { key: 'translate.monthlyLimitUsd', label: 'Monthly translation limit (US$)', kind: 'usd', min: 0, max: 20, help: '0 turns machine translation off.' },
];

const file = () => path.join(config.logsDir, 'settings.json');
const optionOf = (key) => OPTIONS.find((o) => o.key === key);
const slot = (key) => {
  const parts = key.split('.');
  const name = parts.pop();
  return [parts.reduce((o, p) => o[p], config), name];
};
export const valueOf = (key) => {
  const [o, name] = slot(key);
  return o[name];
};
const apply = (key, value) => {
  const [o, name] = slot(key);
  o[name] = value;
};

// What the environment gave, before anything saved is applied.
const defaults = new Map(OPTIONS.map((o) => [o.key, valueOf(o.key)]));
export const defaultOf = (key) => defaults.get(key);

// The alerts address is only ever one this page made: a private ntfy topic
// nobody can guess, or '' for off.
const TOPIC = /^https:\/\/ntfy\.sh\/subs-[0-9a-f]{32}$/;
export const newAlertsAddress = () => `https://ntfy.sh/subs-${randomBytes(16).toString('hex')}`;

const valid = (option, value) => (option.kind === 'bool'
  ? typeof value === 'boolean'
  : option.kind === 'link' ? value === '' || (typeof value === 'string' && value.length <= 4000 && Boolean(baseOf(value)))
  : option.kind === 'alerts' ? value === '' || TOPIC.test(value)
  : typeof value === 'number' && Number.isFinite(value) && value >= option.min && value <= option.max);

// The text a form sends as the option's value, or undefined when it is not one.
export function parseValue(option, text) {
  if (option.kind === 'bool') return text === 'on' ? true : text === 'off' ? false : undefined;
  if (option.kind === 'link') return text === 'off' ? '' : undefined; // a new link is tested first (pages.js)
  if (option.kind === 'alerts') return text === 'on' ? newAlertsAddress() : text === 'off' ? '' : undefined;
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text)) return undefined;
  const n = Number(text);
  return valid(option, n) ? n : undefined;
}

let saved = {};

// Called once on start. An unreadable file must not lift the spending limit:
// translation stays off until a limit is saved again.
export function loadSettings(log = console.log) {
  saved = {};
  for (const o of OPTIONS) apply(o.key, defaults.get(o.key));
  try {
    const got = JSON.parse(readFileSync(file(), 'utf8'));
    if (!got || typeof got !== 'object' || Array.isArray(got)) throw new Error('not a settings object');
    for (const o of OPTIONS) {
      if (Object.hasOwn(got, o.key) && valid(o, got[o.key])) saved[o.key] = got[o.key];
    }
  } catch (e) {
    if (e.code === 'ENOENT') return;
    log(`settings: logs/settings.json could not be read, translation is off (${e.message})`);
    // Kept as a saved value, so saving another option does not bring the
    // environment's limit back at the next start.
    saved = { 'translate.monthlyLimitUsd': 0 };
    apply('translate.monthlyLimitUsd', 0);
    return;
  }
  for (const [key, value] of Object.entries(saved)) apply(key, value);
}

export const isSaved = (key) => Object.hasOwn(saved, key);

let queue = Promise.resolve();
// `value` undefined = reset to the environment's value. Applied once written.
export function changeSetting(key, value) {
  const option = optionOf(key);
  if (!option || (value !== undefined && !valid(option, value))) return Promise.reject(new Error(`not a setting: ${key}`));
  const done = queue.then(async () => {
    const next = { ...saved };
    if (value === undefined) delete next[key];
    else next[key] = value;
    await mkdir(config.logsDir, { recursive: true });
    await writeFile(`${file()}.tmp`, JSON.stringify(next, null, 2));
    await rename(`${file()}.tmp`, file());
    saved = next;
    apply(key, value === undefined ? defaults.get(key) : value);
  });
  queue = done.catch(() => {});
  return done;
}
