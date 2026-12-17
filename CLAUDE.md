# Bilingual Subs: how the work is run

A Stremio/Nuvio subtitle add-on (Chinese line 1, English line 2). README.md explains the code; NOTES.md holds the review backlog and design decisions. Read both before changing behaviour.

## Roles
- **Owner**: decides anything that costs money, changes what users see, or changes matching rules (title choice, sync, what counts as bilingual). Gives the go-ahead for every commit to main, push and redeploy.
- **Lead**: a Claude Code session on the owner's PC (it has the browser sign-ins for Dockhand/Pangolin; the API keys are in `.env`, which is not in git, so worktrees need a copy). Plans, writes briefs, dispatches, merges, tests, deploys. Does not write feature code itself unless the change is a few lines.
- **Builders**: local sessions on the same PC, one per milestone, each in its own git worktree and branch. They write the code and tests.

## Lead rules
- Work is planned as milestones named `v<version>-M<n>` (e.g. `v0.8-M1`). Each gets a brief in `lead/briefs/<milestone>.md`: goal, files to touch, what done looks like (tests, checks), what is out of scope, and which decisions are already made.
- Dispatch with `start_session` (local, fresh context, `use_worktree: true`, branch `builder/<milestone>`), title `builder-<n> · <milestone> <short name>`. The prompt only points at the brief and this file; commit the brief to main first. Builders that touch the same files run one after the other.
- Wait for the builder's end-of-turn note; do not read builder transcripts. Answer a builder's question yourself if the brief or this file settles it, otherwise ask the owner.
- Merge the branch into main locally, then run `npm test` once on the merged result and read its exit code. If it fails, undo the merge and send the milestone back with the failure.
- Real-title checks (`node bin/fetch-subs.js <id> [release]`) use the keys in `.env` and count against download quotas. Machine translation costs about 2 cents per episode: avoid titles that would translate unless that is what is being checked. A brief says which real titles a builder may run; otherwise the lead runs them after the merge.
- Deploy: push main, wait for the GitHub Actions image build, then Dockhand Stacks > bilingual-subs > Redeploy (Pull images ticked), and check the container log. Only with the owner's go-ahead.
- Keep `lead/LOG.md`: one line per event (date, who, milestone, what happened, commit).
- A fresh lead every 2 to 3 milestones and at each version end, only right after a merge with no builder working: write the handover at the end of `lead/LOG.md` (state, open milestones, owner decisions pending), start the successor as a local session, and give the owner its title.
- Nuvio changes: a weekly scheduled task on this PC writes a report of Nuvio's new commits (github.com/NuvioMedia/NuvioMobile) to `lead/nuvio/<date>.md`, covering subtitles, add-on requests, caching, AutoSync and audio sync. The lead turns relevant items into milestones and proposes them to the owner.

## Builder rules
- Read this file, the brief, README.md and the NOTES.md sections the brief names. Touch only the files the brief names; if more are needed or the brief is unclear, stop and ask the lead (end the turn with the question).
- Work in your worktree on branch `builder/<milestone>`. Commit there; never push, never touch main, never redeploy.
- A new worktree has no `node_modules`, `.env` or `tools/` (all gitignored): run `npm ci` first. For real-title runs copy `.env` from `D:\stremio-bilingual-subs` (never commit it) and set `ALASS_PATH=D:\stremio-bilingual-subs\tools\alass\alass-cli.exe`.
- New behaviour gets a test (mock providers, no network) that fails without the change; check that it does. Never change an existing assertion to make code pass.
- Run `npm test` and record its exit code. Run only the real titles the brief allows, and say which real-world checks were not run.
- Finish with a commit whose message starts `DONE <milestone>`, and end the turn with: what changed, the commit, the test exit code, and what was not verified.

## Style
- Short status updates, no em dashes. Separate what was checked from what is inferred.
- Commit messages end with the Co-Authored-By line the session gives.
