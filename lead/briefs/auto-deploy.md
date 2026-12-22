# Brief: automatic deploys for Subs (repo side built 2026-12-22, server side not applied)

Goal: a merge to main goes live by itself, with no browser or PC, and a bad version is taken back by itself. The server gets no new script, open port or credential.

## How it works
1. **Merge to main.** GitHub Actions runs `npm test`, builds the image and pushes `sha-<commit>` and `latest`, as now.
2. **Smoke test in Actions.** Start the new image with no API keys and require `/health` to answer and `/health/deploy` to show the right commit (its source checks cannot pass without keys). If it fails, stop: nothing reaches the server.
3. **Move the `stable` tag** to the new image, after writing down which image `stable` pointed to.
4. **Dockhand's own auto-update**, for the `bilingual-subs` container only, checks `stable` every 10 minutes and recreates the container when it changes.
5. **Live check.** After starting, the new container runs the same checks as `bin/check-deploy.js` against itself (version, subtitle list, subtitle file, Chinese source) and publishes only the commit and `checking`, `passed` or `failed: <check names>` at `/health/deploy`. Actions asks that address for up to 25 minutes until it sees the new commit and `passed`.
6. **Automatic rollback.** If step 5 fails, move `stable` back to the previous image and keep the deploy lock. Wait until the previous commit is live and `passed`, for up to 25 minutes. Only then release the lock, so a later deploy cannot overtake the rollback. The workflow fails either way, so GitHub notifies the owner, and it says plainly if recovery was not confirmed. In that case later deploys stay blocked until someone clears it.

Why step 6 is needed: read in Dockhand 1.0.62 (`recreateContainerFromInspect`), its rollback runs only when the new container cannot be created or started. A container that starts and then answers wrongly is kept.

## Repo changes (one milestone, no server access)
- `Dockerfile`, workflow: pass the commit in as a build argument. `bin/server.js`: new `/health/deploy` with the result of the self-check, run once per start, retrying an unfinished list for a few minutes. `/health` stays as it is for Docker. The output never contains the add-on token, an address or error text. A test covers passed, failed and token hiding. The first rollback target must already have this address, so ship it with a normal deploy first.
- `.github/workflows/`: tests and smoke test before `stable` moves; one deploy at a time; the live check; a manual "roll back to sha-..." workflow. Only runs on main of this repo, never for pull requests from forks.
- `docker-compose.yml`, README: image tag `stable`.
- GitHub secret `HEALTH_URL`: the full `/health/deploy` address including the add-on token, because Pangolin lets only paths behind the token through without a login. Never printed, never in a file.

## Server changes (owner's yes first)
Order matters: `stable` must exist and point at the image already running before the stack changes.
1. Record the running image digest.
2. In the Dockhand stack, change the image line from `:latest` to `:stable` and redeploy. Same image, so users should see only a restart.
3. Turn on auto-update for this one container, every 10 minutes. Dockhand's global auto-update stays off. `dockhand`, `socket-proxy`, the Pangolin stack and `fangyan` are not touched.
4. Rehearse: roll back to the previous `sha-` image with the manual workflow, see it go live, then return.

**Undo:** switch auto-update off, set the image line back to the recorded `sha-` tag, redeploy.

## Limits
- Up to 10 minutes from tag to live, and a bad version can be live for roughly 35 minutes before the rollback lands (less when the self-check reports a failure at once).
- The self-check proves that the add-on can list and serve a subtitle, not that every subtitle is good. Changes to providers, matching or sync still get real-title checks on the PC before the merge.
- Reading the container log after each deploy is replaced by the self-check. This changes the rule in `AGENTS.md`, so the owner's yes to this plan has to cover it, and `AGENTS.md` changes when automation is switched on.
- A provider outage during the check can cause a needless rollback. That is the safe direction.
- A change to the stack's settings or compose file is still a manual server change.

## To confirm before building
- The installed Dockhand version has per-container auto-update with a custom schedule, and it can read the image.
- `<token>/health/deploy` answers from the internet (the Pangolin rule for the token path should cover it).
- **Dockhand notices a moved tag.** The README says its "Check for updates" once missed a new `latest`. If the rehearsal shows the same, do not use its auto-update: use a small updater on the host instead (hokkien-canto D21), as a new plan.
- What the self-check costs in provider requests and translation per start (it must never translate).
- Whether recreating the container outside compose makes Dockhand show the stack as changed.

## Switching it on
Off until the repository variable `AUTO_DEPLOY` is `true`; until then a merge only tests, builds and smoke-tests. Order: deploy this version by hand (the way back needs `/health/deploy`), run "Set the live version" for that commit with "wait" off to create `stable`, do the server changes above, add `HEALTH_URL`, rehearse, then set `AUTO_DEPLOY`. Change the image line in `docker-compose.yml`, the README steps and the deploy rule in `AGENTS.md` at that point.
