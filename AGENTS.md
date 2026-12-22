# Bilingual Subs: how the work is run

A Stremio/Nuvio subtitle add-on (Chinese line 1, English line 2). README.md explains the code; NOTES.md holds the review backlog and design decisions. Read both before changing behaviour.

## Roles
- **Owner**: decides anything that costs money, changes what users see, or changes matching rules (title choice, sync, what counts as bilingual). Gives the go-ahead for every commit to main, push and redeploy.
- **Lead**: Claude by default, in a local session on the owner's PC (the Claude app has the browser sign-ins for Dockhand/Pangolin; the API keys are in `.env`, which is not in git, so worktrees need a copy). Plans, writes briefs, dispatches, merges, tests, deploys. Does not write feature code itself unless the change is a few lines.
- **Builders**: Codex by default, Claude when the lead assigns it. Local sessions on the same PC, one per milestone, each in its own git worktree and branch. They write the code and tests.

## Lead rules
- Work is planned as milestones named `v<version>-M<n>` (e.g. `v0.8-M1`). Each gets a brief in `lead/briefs/<milestone>.md`: goal, files to touch, what done looks like (tests, checks), what is out of scope, and which decisions are already made.
- Dispatch each milestone to a fresh local session in its own git worktree, on branch `builder/<milestone>`, titled `builder-<n> · <milestone> <short name>`. Use whatever the current tool offers: `start_session` with `use_worktree: true` in the Claude app, a new agent with worktree isolation in Paseo, or a manual `git worktree add` plus a new Claude or Codex session. If the tool cannot start one, give the owner the exact prompt to paste. The prompt only points at the brief and this file; commit the brief to main first. Builders that touch the same files run one after the other.
- Wait for the builder's end-of-turn note or its `DONE` commit; do not read builder transcripts. Answer a builder's question yourself if the brief or this file settles it, otherwise ask the owner.
- Merge the branch into main locally, then run `npm test` once on the merged result and read its exit code. If it fails, undo the merge and send the milestone back with the failure.
- Real-title checks (`node bin/fetch-subs.js <id> [release]`) use the keys in `.env` and count against download quotas. Machine translation costs about 2 cents per episode: avoid titles that would translate unless that is what is being checked. A brief says which real titles a builder may run; otherwise the lead runs them after the merge.
- Deploy: push main, wait for the GitHub Actions image build, then Dockhand Stacks > bilingual-subs > Redeploy (Pull images ticked), and check the container log. Only with the owner's go-ahead.
- Keep `lead/LOG.md`: one line per event (date, who, milestone, what happened, commit).
- A fresh lead every 2 to 3 milestones and at each version end, only right after a merge with no builder working: write the handover at the end of `lead/LOG.md` (state, open milestones, owner decisions pending), start the successor as a fresh local session (or give the owner the prompt for it), and give the owner its title.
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

## Working across Claude and Codex (owner decision 2026-12-19, roles updated 2026-12-22)
- These rules apply to both, whichever app starts the session. The owner's explicit decisions and this file take precedence over global defaults. Existing approval gates, security limits and deploy steps stay as they are.
- **One lead at a time.** Codex may lead only after a clean commit, a handover at the end of `lead/LOG.md`, and the owner's go-ahead. The log line says who leads.
- **The builder is chosen before the work starts.** Check that provider has enough usage left for the whole milestone, and do not plan to switch provider halfway through one.
- **If a limit is hit:** commit the work in progress on its branch and write the next step and both providers' state in `lead/LOG.md`. The task may then move once to the other subscription (Paseo's continuity plugin can do this by itself). If that one also runs out, stop and tell the owner. Never switch back and forth, and no paid API use.
- A builder or reviewer never starts another agent.
- **Review by risk.** Routine work: tests plus the lead's check. Deploys, deletions, paid calls, and matching or sync rules: also a review by the provider that did not write the change. For a major design choice, both may plan independently, without seeing the other's plan first.
- A review names concrete failing cases and is checked against the code, tests or real output, not preference. One round, unless it finds a real defect. If a required review cannot be done, stop and tell the owner.
- **Handover:** `lead/LOG.md` is the only one; do not add a HANDOVER.md. After substantive work, record agent, date, branch and commit, what changed, what was checked, the next step and blockers. This includes work done without a separate builder.
- Use the official signed-in tools only. Do not extract tokens, turn off sandboxing or get around an approval. If a handoff could not be started, say so instead of reporting it as done.

## Cloud tasks (Codex cloud or Claude cloud, no access to the owner's PC)
- Do only what the issue or brief says. Work on the task's own branch and propose a pull request; pushing that branch is allowed. Never push to main, merge or deploy.
- There is no `.env`, no API keys, no alass and no `D:` drive. Run `npm ci` and `npm test` only, make no real-title or paid calls, and list what the lead still has to check on the PC.
- The builder rules on file scope, tests and the `DONE` commit still apply. The pull request text replaces the end-of-turn note.

## How the owner likes to work
- Conclusion first, short, phone-sized. No filler. Say what was checked, what is inferred ("probably") and what was not checked.
- Choose small reversible details yourself and say what you chose. Ask before anything costly, public, destructive or on a server.
- After two failed attempts, stop and explain what is blocking you.
- Never report something as done without checking the actual result.
