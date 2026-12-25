// Checks that a machine translation survives a bad answer (v0.18-M6): an empty
// Chinese line is not accepted, a failed request is asked again and doesn't
// throw the title away, finished chunks are kept for the next try, and two
// titles at once can't pass the monthly limit. Claude is a stubbed fetch();
// nothing touches the network and the pauses are shortened to milliseconds.
// Run: node test/translate-failures.js
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-translate-failures-'));
const CACHE = path.join(DATA, 'cache');
process.env.TRANSLATE_CHUNK_LINES = '20';
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = CACHE;
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = 'claude-test';
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';

const requests = []; // chunk requests: { from, count }
let notesRequests = 0;
// (items, lines) => nothing (answer `lines`), an array of lines, or a failure:
// { status, message }, 'drop', 'refusal' or 'broken'.
let fault = null;
const json = (body, status = 200) =>
  // x-should-retry: the SDK's own retries (with their real waits) stay out of it.
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
const message = (model, text, stop = 'end_turn') => json({
  id: 'msg', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }],
  stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 2000 },
});
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  if (body.output_config.format.schema.properties.glossary) {
    notesRequests++;
    return message(body.model, JSON.stringify({ summary: 'Friends talk.', register: 'Casual.', glossary: [] }));
  }
  const content = body.messages[0].content;
  const items = JSON.parse(content.slice(content.indexOf('Translate:\n') + 'Translate:\n'.length));
  requests.push({ from: items[0].i, count: items.length });
  await new Promise((r) => setImmediate(r));
  const good = items.map((it) => ({ i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: `第${it.i}行` }));
  const f = fault?.(items, good);
  if (f === 'drop') throw new TypeError('fetch failed');
  if (f === 'refusal') return message(body.model, '', 'refusal');
  if (f === 'broken') return message(body.model, '{"lines": [');
  if (f && !Array.isArray(f)) return json({ type: 'error', error: { type: 'x_error', message: f.message ?? 'no' } }, f.status);
  return message(body.model, JSON.stringify({ lines: f ?? good }));
};

const { config } = await import('../src/config.js');
const tr = await import('../src/translate.js');
tr.anthropic().maxRetries = 0; // a dropped connection has no header to stop the SDK
Object.assign(tr.RETRY_PAUSE ?? {}, { ms: 3, busyMs: 7 });
// The pauses asked for.
const pauses = [];
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => {
  if (ms === 3 || ms === 7) pauses.push(ms);
  return realTimeout(fn, ms, ...rest);
};
const settle = () => new Promise((r) => realTimeout(r, 100)); // let stray requests show up

const logs = [];
const log = (l) => logs.push(l);
const reference = (hash, n) => ({ hash, cues: Array.from({ length: n }, (_, k) => ({ text: `This is line ${k}.` })) });
const zh = (n) => Array.from({ length: n }, (_, k) => `第${k}行`);
const translate = (hash, n) => tr.translateCues(reference(hash, n), { log });
const parts = () => (existsSync(CACHE) ? readdirSync(CACHE).filter((f) => f.endsWith('.part.json')) : []);
const asked = () => requests.map((r) => `${r.from}+${r.count}`);
const has = (items, i) => items.some((it) => it.i === i);
const reset = () => {
  fault = null;
  requests.length = 0;
  pauses.length = 0;
  logs.length = 0;
  notesRequests = 0;
};

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  reset();
  for (const f of parts()) rmSync(path.join(CACHE, f));
  config.translate.monthlyLimitUsd = null;
  try {
    await fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    failed++;
    console.log(`not ok - ${name}\n${e.stack}`);
  }
};

// ---- Empty Chinese ----

await test('an empty Chinese line for a line with words is asked again', async () => {
  let first = true;
  fault = (items, good) => {
    if (!first) return null;
    first = false;
    return good.map((l, k) => (k === 2 ? { ...l, zh: ' ' } : l));
  };
  assert.deepEqual((await translate('empty', 5)).lines, zh(5));
  assert.equal(requests.length, 2);
  assert.ok(logs.some((l) => /1 line\(s\) left out, from line 3; asking again/.test(l)), logs.join('\n'));
});

await test('an empty Chinese line for a line without words is accepted', async () => {
  fault = (items, good) => good.map((l, k) => (k === 1 ? { ...l, zh: '' } : l));
  const t = await tr.translateCues({ hash: 'note', cues: [{ text: 'Hello there.' }, { text: '♪' }] }, { log });
  assert.deepEqual(t.lines, ['第0行', '']);
  assert.equal(requests.length, 1);
});

// ---- An English subtitle read by OCR ----

await test('l read as I, and a typo the model corrects, are not taken for a slipped line', async () => {
  const ocr = ['The officiaIs onIy cared', 'WouId a citizen have a name?', 'We\'II talk about it.', "l'm from an honourabIe home.", 'Recieve him kindIy.', 'l0 men | sent.'];
  const read = ['The officials only', 'Would a citizen', "We'll talk about", "I'm from an", 'Receive him kindly.', '10 men I'];
  fault = (items, good) => good.map((l) => ({ ...l, en_start: read[l.i] }));
  const t = await tr.translateCues({ hash: 'ocr', cues: ocr.map((text) => ({ text })) }, { log });
  assert.deepEqual(t.lines, zh(6), logs.join('\n'));
  assert.equal(requests.length, 1);
  // A slipped line is still caught: every start is the next line's.
  reset();
  fault = (items, good) => good.map((l) => ({ ...l, en_start: read[Math.min(l.i + 1, 5)] }));
  await tr.translateCues({ hash: 'ocr2', cues: ocr.map((text) => ({ text })) }, { log }).catch(() => {});
  assert.ok(logs.some((l) => /line 1 answered for/.test(l)), logs.join('\n'));
});

// ---- A failed request ----

for (const [what, failure, pause] of [
  ['overloaded (529)', { status: 529 }, 7],
  ['unavailable (503)', { status: 503 }, 7],
  ['a server error (500)', { status: 500 }, 3],
  ['a dropped connection', 'drop', 3],
  ['a refusal', 'refusal', 3],
  ['broken JSON', 'broken', 3],
  ['a text the content filter refused (400)', { status: 400, message: 'Output blocked by content filtering policy' }, 3],
]) {
  await test(`a chunk that fails is asked again after a pause: ${what}`, async () => {
    let first = true;
    fault = (items) => {
      if (!first || !has(items, 20)) return null;
      first = false;
      return failure;
    };
    assert.deepEqual((await translate(what, 60)).lines, zh(60));
    assert.deepEqual(asked().sort(), ['0+20', '20+20', '20+20', '40+20']);
    assert.deepEqual(pauses, [pause]);
  });
}

await test('a chunk that fails twice is asked in halves', async () => {
  fault = (items) => (items.length === 20 && has(items, 20) ? { status: 529 } : null);
  assert.deepEqual((await translate('halves', 60)).lines, zh(60));
  assert.deepEqual(asked().sort(), ['0+20', '20+10', '20+20', '20+20', '30+10', '40+20']);
});

await test('a half that still fails is left without Chinese; the 5% rule decides', async () => {
  fault = (items) => (has(items, 25) ? 'drop' : null);
  const t = await translate('left', 400);
  assert.deepEqual(t.lines, zh(400).map((l, k) => (k >= 20 && k < 30 ? '' : l)));
  assert.equal(requests.length, 20 + 3);
});

for (const status of [401, 403, 404, 400]) {
  await test(`an error every chunk gets (${status}) stops new requests`, async () => {
    // only the first chunk fails, so the others could go on
    fault = (items) => (has(items, 0) ? { status, message: 'credit balance too low' } : null);
    await assert.rejects(translate(`every-${status}`, 1000), { status });
    await settle();
    assert.equal(requests.length, 20, 'only the requests already running of the 50: none again, no new chunk');
    assert.deepEqual(pauses, []);
  });
}

await test('more than 5% lost: no new requests are started', async () => {
  fault = (items, good) => good.slice(1);
  await assert.rejects(translate('lost', 1000), /Claude left 1000 of 1000 lines untranslated/);
  await settle();
  assert.ok(requests.length <= 70, `asked ${requests.length} times; all 50 chunks in full would be 200`);
});

// ---- Finished chunks are kept ----

await test('the next try asks only for what is missing, with the same notes', async () => {
  fault = (items) => (has(items, 100) ? { status: 401 } : null);
  await assert.rejects(translate('resume', 200), { status: 401 });
  assert.equal(parts().length, 1);
  assert.ok(logs.some((l) => /180 finished line\(s\) kept for the next try/.test(l)), logs.join('\n'));
  reset();
  const t = await translate('resume', 200);
  assert.deepEqual(t.lines, zh(200));
  assert.deepEqual(asked(), ['100+20']);
  assert.equal(notesRequests, 0);
  assert.equal(t.notes.summary, 'Friends talk.');
  assert.deepEqual(parts(), [], 'dropped once the title is saved');
});

await test('a half finished chunk: only the other half is asked', async () => {
  fault = (items) => (has(items, 35) ? 'drop' : null);
  await assert.rejects(translate('half', 40), /Claude left 10 of 40 lines untranslated; last error: Connection error/);
  reset();
  assert.deepEqual((await translate('half', 40)).lines, zh(40));
  assert.deepEqual(asked(), ['30+10']);
});

await test('kept lines are for the same model and chunk size only', async () => {
  fault = (items) => (has(items, 20) ? { status: 401 } : null);
  await assert.rejects(translate('model', 40), { status: 401 });
  reset();
  config.translate.claudeModel = 'claude-sonnet-5-5';
  await translate('model', 40);
  config.translate.claudeModel = 'claude-haiku-5-5';
  assert.deepEqual(asked().sort(), ['0+20', '20+20']);
});

await test('kept lines are dropped after 7 days', async () => {
  fault = (items) => (has(items, 20) ? { status: 401 } : null);
  await assert.rejects(translate('old', 40), { status: 401 });
  await assert.rejects(translate('other-old', 40), { status: 401 });
  const made = parts();
  assert.equal(made.length, 2);
  assert.match(readFileSync(path.join(CACHE, made[0]), 'utf8'), /第0行/);
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  for (const f of made) utimesSync(path.join(CACHE, f), eightDaysAgo, eightDaysAgo);
  reset();
  await translate('old', 40);
  assert.deepEqual(asked().sort(), ['0+20', '20+20'], 'all asked again');
  assert.ok(made.every((f) => !parts().includes(f)), 'another title\'s old file goes too');
});

// ---- The monthly limit ----

await test('two titles at once cannot pass the limit between them', async () => {
  config.translate.monthlyLimitUsd = 0.000001;
  const estimate = Number((await translate('a', 100).catch((e) => e.message)).match(/about US\$([\d.]+)/)[1]);
  const spent = (await tr.monthSpend()).usd;
  // room for one of them, not for both
  config.translate.monthlyLimitUsd = spent + estimate * 1.5;
  const results = await Promise.allSettled([translate('one', 100), translate('two', 100)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  const refused = results.find((r) => r.status === 'rejected').reason;
  assert.equal(refused.code, 'TRANSLATE_LIMIT');
  assert.match(refused.message, /running translations about US\$/);
  // once it has ended, only what it really cost counts
  config.translate.monthlyLimitUsd = (await tr.monthSpend()).usd + estimate * 1.5;
  await translate('three', 100);
});

await test('a failed translation holds nothing against the limit', async () => {
  config.translate.monthlyLimitUsd = 0.000001;
  const estimate = Number((await translate('b', 100).catch((e) => e.message)).match(/about US\$([\d.]+)/)[1]);
  fault = () => ({ status: 401 });
  config.translate.monthlyLimitUsd = (await tr.monthSpend()).usd + estimate * 1.5;
  await assert.rejects(translate('broken', 100), { status: 401 });
  fault = null;
  await translate('after', 100);
});

// ---- Retries, restarts and the reservation (v0.18-M9) ----

const partData = () => JSON.parse(readFileSync(path.join(CACHE, parts()[0]), 'utf8'));
const estimateFor = async (start) => {
  const limit = config.translate.monthlyLimitUsd;
  config.translate.monthlyLimitUsd = 0.000001;
  const e = await start().catch((err) => err);
  config.translate.monthlyLimitUsd = limit;
  return Number(e.message.match(/this one about US\$([\d.]+)/)[1]);
};
// Holds the answer to the request from line `from` until `until` returns true.
const holding = async (from, until, run) => {
  const stub = globalThis.fetch;
  let held = false;
  let failure = null; // thrown in here it would only count as a failed request
  globalThis.fetch = async (url, opts) => {
    const response = await stub(url, opts);
    if (!held && opts.body.includes(`Translate:\\n[{\\"i\\":${from},`)) {
      held = true;
      await until().catch((e) => { failure = e; });
    }
    return response;
  };
  try {
    await run();
  } finally {
    globalThis.fetch = stub;
  }
  assert.ok(held, 'the request to hold was made');
  if (failure) throw failure;
};
const waitFor = async (ready) => {
  for (let k = 0; k < 200 && !(await ready()); k++) await new Promise((r) => realTimeout(r, 10));
};

await test('a retry joins missing lines less than 10 apart, and estimates what it sends', async () => {
  fault = (items) => (has(items, 80) ? { status: 401 } : null);
  await assert.rejects(translate('join', 100), { status: 401 });
  // Lines 2, 11, 18 and 27 are near each other (but 2 to 27 is more than a
  // chunk); 60 and 70 are 10 apart.
  const missing = [2, 11, 18, 27, 60, 70];
  const part = partData();
  part.lines = Object.fromEntries(zh(100).map((_, k) => [k, `KEPT-${k}`]).filter(([k]) => !missing.includes(k)));
  writeFileSync(path.join(CACHE, parts()[0]), JSON.stringify(part));

  const price = config.translate.claudePrices['claude-haiku-5-5'];
  config.translate.claudePrices['claude-haiku-5-5'] = { input: 1000, output: 1000 };
  const sent = [[2, 17], [27, 1], [60, 1], [70, 1]];
  const chars = sent.flatMap(([from, n]) => reference('join', 100).cues.slice(from, from + n)).reduce((n, c) => n + c.text.length, 0);
  const estimate = await estimateFor(() => translate('join', 100));
  config.translate.claudePrices['claude-haiku-5-5'] = price;
  // No notes request (they are kept), four requests, 20 lines.
  const expected = ((chars / 3.5 + 20 * 15 + 4 * 1000 + 20 * 65) * 1000) / 1e6;
  assert.ok(Math.abs(estimate - expected) < 0.001, `estimate ${estimate}, sent about ${expected}`);

  reset();
  const t = await translate('join', 100);
  assert.deepEqual(asked(), sent.map(([from, n]) => `${from}+${n}`));
  assert.deepEqual(t.lines, zh(100).map((l, k) => (missing.includes(k) ? l : `KEPT-${k}`)), 'kept lines stay as they were');
});

await test('a line refused on its own is asked for twice, not again as its own half', async () => {
  // 21 lines are a chunk of 20 and one of a single line.
  fault = (items) => (has(items, 20) ? 'refusal' : null);
  const t = await translate('lone', 21);
  assert.deepEqual(asked().filter((a) => a.startsWith('20+')), ['20+1', '20+1']);
  assert.deepEqual(t.lines.slice(0, 20), zh(20));
  assert.equal(t.lines[20], '', 'left without Chinese');
  assert.ok(logs.some((l) => /line.* 21-21: .* again; left without/.test(l)), logs.join('\n'));
});

await test('finished chunks are written while a title is still being translated', async () => {
  let midway = 0;
  await holding(180, async () => {
    await waitFor(() => parts().length && Object.keys(partData().lines).length >= 100);
    midway = parts().length ? Object.keys(partData().lines).length : 0;
  }, async () => assert.deepEqual((await translate('restart', 200)).lines, zh(200)));
  assert.ok(midway >= 100, `${midway} lines on disk before the last answer`);
  assert.deepEqual(readdirSync(CACHE).filter((f) => f.startsWith('translate-')), []);
});

await test('every line is on disk before the title is saved', async () => {
  // A folder where the title's index is written makes saving it fail.
  const id = 'translate:zh-hans:v2:unsaved';
  const blocker = path.join(CACHE, createHash('sha1').update(id).digest('hex').slice(0, 16), 'index.json.tmp');
  mkdirSync(blocker, { recursive: true });
  await assert.rejects(translate('unsaved', 40), { code: 'EISDIR' });
  assert.equal(parts().length, 1);
  assert.equal(Object.keys(partData().lines).length, 40);
  rmSync(blocker, { recursive: true });
  reset();
  assert.deepEqual((await translate('unsaved', 40)).lines, zh(40));
  assert.deepEqual(asked(), []);
  assert.equal(notesRequests, 0);
});

await test('a running title is not counted twice against the limit', async () => {
  const big = await estimateFor(() => translate('big', 200));
  const small = await estimateFor(() => translate('small', 100));
  const before = (await tr.monthSpend()).usd;
  let limit;
  await holding(180, async () => {
    // the notes and nine chunks are paid
    await waitFor(async () => (await tr.monthSpend()).usd >= before + 0.0109);
    const paid = (await tr.monthSpend()).usd - before;
    limit = before + big + small + paid / 2;
    config.translate.monthlyLimitUsd = limit;
    assert.deepEqual((await translate('small', 100)).lines, zh(100));
  }, () => translate('big', 200));
  assert.ok(limit > before);
});

console.log(`\n${passed} passed${failed ? `, ${failed} failed` : ''}`);
if (failed) process.exitCode = 1;
