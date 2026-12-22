// Self-check after a start: the same checks as bin/check-deploy.js, run by the
// server against itself. The deploy workflow reads the result at
// <token>/health/deploy and takes a bad version back (lead/briefs/auto-deploy.md).
import { config } from './config.js';
import { neverTranslate } from './jobs.js';
import { checkDeploy } from '../bin/check-deploy.js';

export const CHECK_TITLE = 'tt1375666';
// Longer than the 10 minutes a temporary search failure is remembered (jobs.js).
const ATTEMPTS = 25;
const PAUSE_MS = 30_000;

const state = { status: 'off', failed: [] };

// "<commit> passed", "<commit> checking", "<commit> off" or
// "<commit> failed: <check names>". Check names only: no error text, address
// or token.
export const selfCheckLine = (commit = config.commit) =>
  `${commit || 'unknown'} ${state.status}${state.failed.length ? `: ${state.failed.join(', ')}` : ''}`;

// A failing check is tried again, since a list takes a while to finish and a
// source can be down for a moment. Resolves with the final status.
export async function runSelfCheck({ log = console.log, check = checkDeploy, attempts = ATTEMPTS, pauseMs = PAUSE_MS } = {}) {
  state.status = 'checking';
  state.failed = [];
  neverTranslate.add(CHECK_TITLE); // a check must never cost money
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
  state.failed = failed;
  state.status = failed.length ? 'failed' : 'passed';
  log(`self-check ${selfCheckLine()}`);
  return state.status;
}
