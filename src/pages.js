import { readFile } from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { testLink } from './aiostreams.js';
import { config } from './config.js';
import { parseVideoId, videoKey, videoLabel, isYouTube } from './episode.js';
import { isRebuilding, readVerdicts, reportBad, savedResult, undoReport } from './jobs.js';
import { realNameOf, tellsVersion } from './names.js';
import { emptyChinese, readRecords } from './report.js';
import { CHECK_EPISODE, CHECK_TITLE } from './selfcheck.js';
import { notify } from './watch.js';
import { OPTIONS, changeSetting, defaultOf, isSaved, parseValue, valueOf } from './settings.js';

// Two private pages for the owner's phone: <token>/status (what was chosen for
// recent titles, and "This one was wrong") and <token>/settings (switches).
// Plain HTML forms, no scripts. All links are relative, so the token is never
// written into a page.
const TITLES = 30;
// A play this long after the search is one of the saved result; sooner it is
// the player fetching what it has just asked for.
const PLAYED_AGAIN_MS = 60 * 60 * 1000;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const page = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root { color-scheme: light dark; }
body { font: 16px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 40rem; padding: 0.75rem; overflow-wrap: anywhere; }
h1 { font-size: 1.3rem; }
section { border: 1px solid #8886; border-radius: 0.6rem; padding: 0.75rem; margin: 0 0 0.75rem; }
h2 { font-size: 1.05rem; margin: 0 0 0.25rem; }
p { margin: 0.25rem 0; }
.small { font-size: 0.85rem; opacity: 0.75; }
form { margin: 0.5rem 0 0; }
button, input { font: inherit; padding: 0.55rem 0.9rem; border-radius: 0.5rem; border: 1px solid #888a; }
input[type=number] { width: 6rem; }
</style>
</head>
<body>
<p><a href="status">Recent titles</a> | <a href="settings">Settings</a></p>
<h1>${esc(title)}</h1>
${body}
</body>
</html>
`;

const hidden = (fields) => Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
const form = (action, fields, button, extra = '') => `<form method="post" action="${esc(action)}">${hidden(fields)}${extra}<button>${esc(button)}</button></form>`;

const SOURCES = { opensubtitles: 'OpenSubtitles', subdl: 'SubDL', assrt: 'assrt', wyzie: 'Wyzie', subsource: 'SubSource', zhsub: 'Zimuku & SubHD', builtin: 'inside the video' };
const sourceOf = (id) => {
  const name = String(id).split(':')[0];
  return SOURCES[name] || name;
};

const OUTCOMES = {
  merged: 'Chinese and English files put together',
  bilingual: 'One file with both languages',
  'chinese-only': 'Chinese only',
  translated: 'Machine translation',
  nothing: 'No Chinese subtitle found',
  'title-mismatch': 'The episode could not be found by its title',
};
// Error texts can hold addresses with keys in them, so they are not shown.
const outcomeText = (o) => (String(o).startsWith('failed') ? 'The search failed (details are in the server log)' : OUTCOMES[o] || o);

function warningText(w) {
  let m = /^(\d+) of (\d+) cues without Chinese \(longest run (\d+)\)$/.exec(w);
  if (m) return `${m[1]} of ${m[2]} lines have no Chinese (up to ${m[3]} in a row)`;
  m = /^alt timing used \((.*)\)$/.exec(w);
  if (m) return `A second timing is offered (${m[1]} apart)`;
  if (w === 'English reference has no release match') return 'The English file used for timing may be from another version';
  if (w.startsWith('viewer asked for another subtitle')) return '"Try next" was used';
  return w;
}

// The latest record for each title and file name. "Try next" records are about
// the second subtitle, so they only add their warning.
function latest(records) {
  const rows = new Map();
  const asked = new Map();
  for (const r of records) {
    if (!r || typeof r.imdbId !== 'string' || !Number.isFinite(r.at)) continue;
    const key = `${r.id}|${r.file || ''}`;
    if (r.another) asked.set(key, r.warnings || []);
    else if (!rows.has(key) || rows.get(key).at <= r.at) rows.set(key, r);
  }
  return new Map([...rows.entries()]
    .map(([key, r]) => [key, { ...r, warnings: [...(r.warnings || []), ...(asked.get(key) || [])] }]));
}

// When titles were last played, from logs/watch.json (src/watch.js keeps it
// for 30 days). The self-check's own requests are not plays.
async function plays() {
  let items = {};
  try {
    items = JSON.parse(await readFile(path.join(config.logsDir, 'watch.json'), 'utf8')).items || {};
  } catch {
    return [];
  }
  return Object.values(items).filter((i) => typeof i?.video?.imdbId === 'string' && Number.isFinite(i.playedAt))
    .filter((i) => i.filename || ![CHECK_TITLE, CHECK_EPISODE].includes(videoKey(i.video)));
}

// The rows of the page, the latest searched or played first. A title played
// from a saved result long after its search moves up; one whose record is gone
// is listed from the saved result.
async function recent(records) {
  const rows = latest(records);
  for (const p of await plays()) {
    const video = videoOf(p.video);
    const file = p.filename || null;
    const key = `${videoLabel(video)}|${file || ''}`;
    const r = rows.get(key);
    if (r) {
      if (p.playedAt - r.at >= PLAYED_AGAIN_MS) rows.set(key, { ...r, playedAt: p.playedAt });
      continue;
    }
    const saved = await savedResult(video, file);
    if (!saved) continue;
    const title = records.findLast((x) => x?.imdbId === video.imdbId && x.title)?.title ?? null;
    rows.set(key, { ...video, id: videoLabel(video), file, title, at: null, playedAt: p.playedAt, outcome: saved.mode || null, zh: saved.zh ?? null, en: null, engine: null, warnings: [] });
  }
  const when = (r) => r.playedAt ?? r.at;
  return [...rows.values()].sort((a, b) => when(b) - when(a)).slice(0, TITLES);
}

// How the saved subtitle sits on the video's own subtitle times (jobs.js).
function timingText(timing) {
  if (!timing) return 'not checked';
  if (timing.ok) return timing.ruler === 'own' ? 'checked against the video' : 'checked against another copy of the same length';
  // A point with no lines to compare has no offMs. When none is over half a
  // second off, it failed on the fit as a whole: no figure to give.
  const worst = Math.max(0, ...(timing.points || []).map((p) => Math.abs(p.offMs ?? 0)));
  return worst > 500 ? `off by up to ${(worst / 1000).toFixed(1)} s` : 'may be off';
}

const videoOf = (r) => ({ imdbId: r.imdbId, season: r.season ?? null, episode: r.episode ?? null });

const time = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 16);

// `aiFiles`: ids of subtitle files that are someone else's machine translation.
async function row(r, verdicts, aiFiles) {
  const video = videoOf(r);
  const vk = videoKey(video);
  const saved = await savedResult(video, r.file);
  // What is served now, which after a kept rebuild is not the last record's.
  const zh = saved && saved.zh !== undefined ? saved.zh : r.zh;
  const translated = saved?.mode ? saved.mode === 'translated' : r.outcome === 'translated';
  const lines = [];
  if (r.outcome) lines.push(`<p>${esc(outcomeText(r.outcome))}</p>`);
  if (r.playedAt) lines.push(`<p>Played from the saved subtitle: ${esc(time(r.playedAt))}</p>`);
  // A YouTube drama's Chinese is its saved track; what is translated is the English.
  if (isYouTube(video)) {
    lines.push('<p>Chinese: the saved YouTube track</p>');
    if (translated) lines.push(`<p>English: machine translation${r.engine ? ` by ${esc(r.engine)}` : ''}</p>`);
  } else if (translated) lines.push(`<p>Chinese: machine translation${r.engine ? ` by ${esc(r.engine)}` : ''}</p>`);
  else if (aiFiles.has(zh || r.zh)) lines.push('<p>Chinese: machine translated by someone else</p>');
  else if (zh || r.zh) lines.push('<p>Chinese: an existing subtitle file, not translated by this add-on</p>');
  const used = [zh && `Chinese from ${sourceOf(zh)} (${zh})`, r.en && `English from ${sourceOf(r.en)} (${r.en})`].filter(Boolean);
  if (used.length) lines.push(`<p class="small">${esc(used.join('; '))}</p>`);
  if (saved) {
    const e = emptyChinese(saved.srt);
    if (e.cues) lines.push(`<p>Lines without Chinese: ${esc(((e.empty / e.cues) * 100).toFixed(1))}% (${e.empty} of ${e.cues})</p>`);
  } else {
    lines.push('<p class="small">No subtitle is saved for this file now.</p>');
  }
  const guess = !saved?.timing?.ok && Boolean(r.file) && !tellsVersion(r.file) && !(await realNameOf(video, r.file));
  if (saved) lines.push(`<p>Timing: ${esc(timingText(saved.timing))}</p>`);
  if (saved) lines.push(`<p>Timing is a guess: ${guess ? 'yes, the file name does not say which version this is' : 'no'}</p>`);
  for (const w of r.warnings) lines.push(`<p>Warning: ${esc(warningText(w))}</p>`);
  const list = verdicts[vk] || [];
  for (const v of list) {
    const now = isRebuilding(video) ? 'Looking for another one.' : v.id === zh ? 'Nothing else was found, so it is still in use.' : '';
    lines.push(`<p><strong>Reported as wrong</strong>: ${esc(v.id)}. ${esc(now)}</p>`);
    lines.push(form('status/undo', { video: vk, zh: v.id }, 'Undo'));
  }
  if (saved && !translated && zh && !list.some((v) => v.id === zh)) {
    lines.push(form('status/report', { video: vk, file: r.file || '', zh }, 'This one was wrong'));
  }
  return `<section>
<h2>${esc(r.title || r.imdbId)}${r.season != null ? ` ${esc(videoLabel(video).split(' ')[1] || '')}` : ''}</h2>
<p class="small">${r.at ? `${esc(time(r.at))} | ` : ''}${esc(videoLabel(video))}${r.file ? ` | ${esc(r.file)}` : ''}</p>
${lines.join('\n')}
</section>`;
}

async function statusPage() {
  let verdicts = {};
  let broken = '';
  try {
    verdicts = await readVerdicts();
  } catch {
    broken = '<p><strong>The saved reports (logs/verdicts.json) cannot be read.</strong></p>';
  }
  const records = await readRecords();
  const aiFiles = new Set(records.filter((r) => r?.aiFile && r.zh).map((r) => r.zh));
  const rows = [];
  for (const r of await recent(records)) rows.push(await row(r, verdicts, aiFiles));
  return page('Recent titles', broken + (rows.join('\n') || '<p>Nothing has been searched yet.</p>'));
}

const shown = (o, v) => {
  if (o.kind === 'bool' || o.kind === 'alerts' || o.kind === 'link') return v ? 'on' : 'off';
  return v === null ? 'no limit' : `US$${v}`;
};

// Phone alerts: turning them on makes a private ntfy topic to subscribe to.
function alertsSection(o, note) {
  const url = valueOf(o.key);
  const topic = /^https:\/\/ntfy\.sh\/([\w-]+)$/.exec(url)?.[1];
  const how = topic
    ? `<p>1. Install the free <strong>ntfy</strong> app from the App Store or Play Store.</p>
<p>2. In the app, add a subscription (the + button) with this topic name:<br><code>${esc(topic)}</code></p>
<p>3. Come back here and send a test.</p>
<p class="small">Keep the name private: anyone who has it can read the alerts. They pass through ntfy.sh and hold the title only.</p>`
    : '<p class="small">The address was set on the server.</p>';
  return `<section>
<h2>${esc(o.label)}: ${url ? 'on' : 'off'}</h2>
<p class="small">${esc(o.help)}</p>
${note ? `<p><strong>${esc(note)}</strong></p>` : ''}
${url ? `${how}${form('settings/test-alert', {}, 'Send a test alert')}${form('settings', { key: o.key, value: 'off' }, 'Turn off')}` : form('settings', { key: o.key, value: 'on' }, 'Turn on phone alerts')}
</section>`;
}

const LINK_NOTES = { ok: 'Saved, and the link works.', bad: 'Not saved: that link did not answer as AIOStreams. Copy it again from Nuvio.' };
// The saved link is never shown, only whether there is one.
function linkSection(o, note) {
  const on = Boolean(valueOf(o.key));
  return `<section>
<h2>${esc(o.label)}: ${on ? 'on' : 'off'}</h2>
<p class="small">${esc(o.help)}</p>
${note ? `<p><strong>${esc(note)}</strong></p>` : ''}
<p>Paste the AIOStreams address from Nuvio's add-ons (it ends in <code>/manifest.json</code>). It is kept on your server and not shown again.</p>
${form('settings/link', { key: o.key }, on ? 'Replace' : 'Save', '<input type="password" name="value" autocomplete="off" required aria-label="AIOStreams address"> ')}
${on ? form('settings', { key: o.key, value: 'off' }, 'Turn off') : ''}
</section>`;
}

const ALERT_NOTES = { sent: 'Test sent. It should reach your phone within a minute.', failed: 'The test could not be sent. Try again later.' };

function settingsPage(alert, link) {
  const sections = OPTIONS.map((o) => {
    if (o.kind === 'alerts') return alertsSection(o, ALERT_NOTES[alert]);
    if (o.kind === 'link') return linkSection(o, LINK_NOTES[link]);
    const value = valueOf(o.key);
    const control = o.kind === 'bool'
      ? form('settings', { key: o.key, value: value ? 'off' : 'on' }, value ? 'Turn off' : 'Turn on')
      : form('settings', { key: o.key }, 'Save', `<input type="number" name="value" min="${o.min}" max="${o.max}" step="0.01" inputmode="decimal" required aria-label="${esc(o.label)}" value="${esc(value ?? '')}"> `);
    const from = isSaved(o.key)
      ? `<p class="small">Changed here. Server default: ${esc(shown(o, defaultOf(o.key)))}</p>${form('settings', { key: o.key, reset: '1' }, 'Reset')}`
      : '<p class="small">Server default</p>';
    return `<section>
<h2>${esc(o.label)}: ${esc(shown(o, value))}</h2>
<p class="small">${esc(o.help)}</p>
${control}
${from}
</section>`;
  });
  return page('Settings', `<p class="small">Changes to entries show the next time a title is opened (a player may keep its list for up to 6 hours). Sound descriptions, gaps, adverts and Simplified apply to subtitles built from now on.</p>\n${sections.join('\n')}`);
}

// A change must come from one of these pages, not from another site.
function sameOrigin(req) {
  const site = req.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  const origin = req.get('origin');
  if (!origin) return false;
  try {
    const { host } = new URL(origin);
    if (config.publicUrl && host === new URL(config.publicUrl).host) return true;
    return host === (req.get('x-forwarded-host') || req.get('host'));
  } catch {
    return false;
  }
}

// Only these fields, each at most once and as text.
function fields(body, names) {
  const ok = body && Object.entries(body).every(([k, v]) => names.includes(k) && typeof v === 'string');
  return ok ? body : null;
}

const refuse = (res, status = 400) => res.status(status).type('text/plain').send('Request refused.');

// Mounted under /<token>/ by bin/server.js. Without a token there are no pages:
// anyone reaching the server could change the spending limit.
export function pagesRouter(log = console.log) {
  const router = express.Router();
  if (!config.addonToken) return router;
  const paths = ['/status', '/status/report', '/status/undo', '/settings', '/settings/test-alert', '/settings/link'];
  router.use(paths, (req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    next();
  });
  const handle = (fn) => (req, res, next) => fn(req, res, next).catch((e) => {
    log(`page ${req.path} failed: ${e.message}`);
    if (!res.headersSent) res.status(500).type('text/plain').send('Something went wrong. See the server log.');
  });
  // "status/" would break the relative links: sent back to "status".
  const show = (name, render) => handle(async (req, res) => {
    if (req.path.endsWith('/')) return res.redirect(303, `../${name}`);
    res.type('text/html; charset=utf-8').send(await render(req));
  });
  const post = [
    (req, res, next) => (sameOrigin(req) ? next() : refuse(res, 403)),
    express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 10 }),
  ];

  router.get('/status', show('status', statusPage));
  router.get('/settings', show('settings', async (req) => settingsPage(['sent', 'failed'].includes(req.query.alert) ? req.query.alert : null, ['ok', 'bad'].includes(req.query.link) ? req.query.link : null)));

  router.post('/status/report', post, handle(async (req, res) => {
    const body = fields(req.body, ['video', 'file', 'zh']);
    const video = body?.video && parseVideoId(body.video);
    if (!video || videoKey(video) !== body.video || !body.zh) return refuse(res);
    const filename = body.file || null;
    // Only a file this title really got can be reported.
    const known = (await savedResult(video, filename))?.zh === body.zh
      || (await readRecords()).some((r) => r.imdbId === video.imdbId && (r.season ?? null) === video.season && (r.episode ?? null) === video.episode && (r.file || null) === filename && r.zh === body.zh);
    if (!known) return refuse(res);
    await reportBad(video, filename, body.zh, log);
    res.redirect(303, '../status');
  }));

  router.post('/status/undo', post, handle(async (req, res) => {
    const body = fields(req.body, ['video', 'zh']);
    const video = body?.video && parseVideoId(body.video);
    if (!video || videoKey(video) !== body.video || !body.zh) return refuse(res);
    await undoReport(video, body.zh, log);
    res.redirect(303, '../status');
  }));

  router.post('/settings', post, handle(async (req, res) => {
    const body = fields(req.body, ['key', 'value', 'reset']);
    const option = OPTIONS.find((o) => o.key === body?.key);
    if (!option || (body.reset === undefined) === (body.value === undefined)) return refuse(res);
    const value = body.reset === undefined ? parseValue(option, body.value) : undefined;
    if (body.reset === undefined && value === undefined) return refuse(res);
    await changeSetting(option.key, value);
    // The alerts address is private: not in the log.
    log(`settings: ${option.key} ${value === undefined ? 'reset' : `set to ${option.kind === 'alerts' ? (value ? 'on' : 'off') : option.kind === 'link' ? 'off' : value}`}`);
    res.redirect(303, 'settings');
  }));

  let lastTest = 0;
  router.post('/settings/test-alert', post, handle(async (req, res) => {
    if (!fields(req.body, []) || Date.now() - lastTest < 5000) return refuse(res);
    lastTest = Date.now();
    const sent = await notify('Test alert from your subtitle add-on', log);
    res.redirect(303, `../settings?alert=${sent ? 'sent' : 'failed'}`);
  }));

  router.post('/settings/link', post, handle(async (req, res) => {
    const body = fields(req.body, ['key', 'value']);
    const option = OPTIONS.find((o) => o.key === body?.key && o.kind === 'link');
    if (!option || !body.value || body.value.length > 4000) return refuse(res);
    const works = await testLink(body.value);
    if (works) {
      await changeSetting(option.key, body.value.trim());
      log(`settings: ${option.key} set`);
    }
    res.redirect(303, `../settings?link=${works ? 'ok' : 'bad'}`);
  }));

  // A body that is too large or unreadable.
  router.use(paths, (err, req, res, next) => refuse(res, err.status || 400));
  return router;
}
