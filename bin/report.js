#!/usr/bin/env node
// Prints the problem report for the last 7 days, from logs/jobs.jsonl, now
// (the weekly one is written by housekeeping; see src/report.js).
//   node bin/report.js          the report as text
//   node bin/report.js --json   the same as JSON
import { WEEK_MS, formatReport, reportFor } from '../src/report.js';

const now = Date.now();
const rep = await reportFor(now - WEEK_MS, now + 1);
process.stdout.write(process.argv.includes('--json') ? `${JSON.stringify(rep, null, 2)}\n` : formatReport(rep));
