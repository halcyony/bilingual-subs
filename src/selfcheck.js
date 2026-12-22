// Self-check after a start: the same checks as bin/check-deploy.js, run by the
// server against itself. The deploy workflow reads the result at
// <token>/health/deploy and takes a bad version back (lead/briefs/auto-deploy.md).
// A film is checked first, then a TV episode.
import { config } from './config.js';
import { jobKey, neverTranslate, status } from './jobs.js';
import { parseVideoId } from './episode.js';
import { checkDeploy } from '../bin/check-deploy.js';

export const CHECK_TITLE = 'tt1375666';
export const CHECK_EPISODE = 'tt0108778:1:1'; // Friends S01E01
// Longer than the 10 minutes a temporary search failure is remembered (jobs.js).
const ATTEMPTS = 25;
const PAUSE_MS = 30_000;
const EPISODE_ATTEMPTS = 10;
// The deploy script waits 30 minutes (deploy.sh), of which Dockhand may take
// 10 to start the new image. No episode retry starts later than this after the
// film's check began; one attempt takes a minute at most.
const BUDGET_MS = 15 * 60_000;
// The failures jobs.js remembers for "there is nothing to show". Any other
// remembered failure is an exception in the add-on.
const NOTHING_FOUND = /^no (usable Chinese or bilingual subtitles|Chinese subtitle) found/;

const state = { status: 'off', failed: [] };

// "<commit> passed", "<commit> checking", "<commit> off" or
// "<commit> failed: <check names>". Check names only: no error text, address
// or token.
export const selfCheckLine = (commit = config.commit) =>
  `${commit || 'unknown'} ${state.status}${state.failed.length ? `: ${state.failed.join(', ')}` : ''}`;

// A failing check is tried again, since a list takes a while to finish and a
// source can be down for a moment. Resolves with the final status.
// `episode: null` leaves the episode out.
export async function runSelfCheck({ log = console.log, check = checkDeploy, attempts = ATTEMPTS, pauseMs = PAUSE_MS, episode = CHECK_EPISODE, episodeAttempts = EPISODE_ATTEMPTS, budgetMs = BUDGET_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  state.status = 'checking';
  state.failed = [];
  neverTranslate.add(CHECK_TITLE); // a check must never cost money
  if (episode) neverTranslate.add(episode);
  let failed = [];
  for (let i = 1; i <= attempts; i++) {
    let fileChecked = false;
    try {
      failed = await check({
        base: `http://127.0.0.1:${config.port}`,
        id: CHECK_TITLE,
        print: (l) => { if (/^ok +file\b/.test(l)) fileChecked = true; },
      });
    } catch {
      failed = ['error'];
    }
    // checkDeploy skips the file while the list isn't finished; here that is
    // not good enough.
    if (!failed.length && !fileChecked) failed = ['file'];
    if (!failed.length) break;
    if (i < attempts) await new Promise((r) => setTimeout(r, pauseMs));
  }
  if (!failed.length && episode) failed = await checkEpisode({ log, check, id: episode, attempts: episodeAttempts, pauseMs, deadline });
  state.failed = failed;
  state.status = failed.length ? 'failed' : 'passed';
  log(`self-check ${selfCheckLine()}`);
  return state.status;
}

// The names of what the add-on did wrong for the episode, [] when nothing. A
// source that is down or has nothing is only logged: it must not take a good
// version back.
async function checkEpisode({ log, check, id, attempts, pauseMs, deadline }) {
  const note = async () => {
    const s = await status(jobKey(parseVideoId(id), null));
    return s.state === 'failed' ? s : null;
  };
  // A failure remembered from before this check (the results folder outlives a
  // deploy) says nothing about this version.
  const old = await note();
  let failed = [];
  for (let i = 1; i <= attempts; i++) {
    let fileChecked = false;
    try {
      failed = await check({
        base: `http://127.0.0.1:${config.port}`,
        id,
        titleOnly: true,
        print: (l) => { if (/^ok +episode-file\b/.test(l)) fileChecked = true; },
      });
      if (!failed.length && fileChecked) return [];
      const now = await note();
      if (now && !(old && now.error === old.error && now.retryInMs <= old.retryInMs)) {
        if (!NOTHING_FOUND.test(now.error)) return ['episode-error'];
        if (!failed.length) {
          log('self-check episode: nothing found or a source failed, not counted against this version');
          return [];
        }
      }
    } catch {
      failed = ['episode-error'];
    }
    if (i === attempts || Date.now() + pauseMs >= deadline) break;
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  if (!failed.length) log('self-check episode: no file to check yet (still searching, or an earlier failure is remembered), not counted against this version');
  return failed;
}
