# Brief: automatic deploys for Subs (plan, nothing applied yet)

Goal: a merge to main goes live by itself, with no browser or PC, and a bad version is taken back by itself. The server gets no new script, open port or credential.

## How it works
1. **Merge to main.** GitHub Actions runs `npm test`, builds the image and pushes `sha-<commit>` and `latest`, as now.
2. **Smoke test in Actions.** Start the new image with no API keys and require `/health` to answer with the right commit. If it fails, stop: nothing reaches the server.
3. **Move the `stable` tag** to the new image, after writing down which image `stable` pointed to.
4. **Dockhand's own auto-update**, for the `bilingual-subs` container only, checks `stable` every 10 minutes and recreates the container when it changes.
5. **Live check in Actions.** Ask the public `/health` for up to 25 minutes until it reports the new commit three times in a row.
6. **Automatic rollback.** If step 5 fails, move `stable` back to the previous image. Dockhand picks that up within 10 minutes. The workflow fails, so GitHub notifies the owner.

Why step 6 is needed: read in Dockhand 1.0.62 (`recreateContainerFromInspect`), its rollback runs only when the new container cannot be created or started. A container that starts and then answers wrongly is kept.

## Repo changes (one milestone, no server access)
- `Dockerfile`, workflow: pass the commit in as a build argument. `bin/server.js`: `/health` returns `ok <commit>`, still status 200. The repo is public, so the commit is not a secret.
- `.github/workflows/`: tests and smoke test before `stable` moves; one deploy at a time; the live check; a manual "roll back to sha-..." workflow. Only runs on main of this repo, never for pull requests from forks.
- `docker-compose.yml`, README: image tag `stable`.
- GitHub secret `HEALTH_URL`: the public `/health` address. Never printed, never in a file.

## Server changes (owner's yes first)
Order matters: `stable` must exist and point at the image already running before the stack changes.
1. Record the running image digest.
2. In the Dockhand stack, change the image line from `:latest` to `:stable` and redeploy. Same image, so users should see only a restart.
3. Turn on auto-update for this one container, every 10 minutes. Dockhand's global auto-update stays off. `dockhand`, `socket-proxy`, the Pangolin stack and `fangyan` are not touched.
4. Rehearse: roll back to the previous `sha-` image with the manual workflow, see it go live, then return.

**Undo:** switch auto-update off, set the image line back to the recorded `sha-` tag, redeploy.

## Limits
- Up to 10 minutes from tag to live, and a bad version can be live for about 35 minutes before the rollback lands.
- `/health` proves that the add-on is up on the right version, not that subtitles are good. `node bin/check-deploy.js` stays a manual check for changes to providers, matching or sync.
- A change to the stack's settings or compose file is still a manual server change.

## To confirm before building
- The installed Dockhand version has per-container auto-update with a custom schedule, and it can read the image.
- `/health` is reachable from the internet through Pangolin without a sign-in.
- Whether recreating the container outside compose makes Dockhand show the stack as changed.
