---
name: publish
description: >
  Publish: move the server and the clientJS client from develop to the release stack that runs in Docker (the game server on :5000 and
  the client host on :8080, which the Telegram Mini App and webrpg.darxeagle.com use). Use when the user says publish, release, "запубликуй",
  "выкати", "залей на релиз / в телегу / на сайт", asks to roll back the release, or asks what is running in release. Not for starting the
  dev servers (server-test / clientjs previews) and not for the frozen Godot client.
---

# publish: develop -> release

**Model.** `develop` is where work lands and is tried on the dev servers (`server-test` 5099 + `clientjs` 8200, throw-away database
`webrpg_agent`). **Release** is the Docker stack in `release/docker-compose.yml`: container `webrpg-release-server-1` (port 5000, database
`webrpg` in the long-running `webmmorpg-postgres-1`) and `webrpg-release-client-1` (nginx, port 8080: `/play/` = the client, plus maps / art /
sprites / icons, `/api` + `/ws` proxied to the server). The Cloudflare tunnel points `webrpg.darxeagle.com` -> 8080 and
`webrpg-server.darxeagle.com` -> 5000; every published client connects to the release server. The `release` git branch is just a pointer to the
commit that is published: nobody commits to it.

## Steps

1. **Only committed work is published.** `git status`: if the work the user means is not committed on `develop` (or still sits on a feature
   branch), say so and stop; merging a branch into develop is the user's call, not part of publish. `.claude/launch.json` edits never count.
2. **Checks** (skip only if the user said to): `cd clientJS && node node_modules/vitest/vitest.mjs run` and
   `dotnet test tests/WebRpg.Tests.csproj --filter "Category!=Location" -p:BaseOutputPath=C:/Projects/WebMmorpgGodot/.claude/temp/publish/bin/`
   (see the root CLAUDE.md for the known flaky classes; re-run those alone). Failures that are not known flakies or the already-listed
   stale ones: tell the user what failed and ask before publishing.
3. **Docker Desktop must be running** (start it with `Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"` and wait for `docker info`).
4. **Run** `powershell -File release/publish.ps1` (takes minutes the first time: image layers; later builds are cached). It sets `release :=
   develop`, exports that commit cleanly, builds `webrpg-server` and `webrpg-client`, applies the EF migrations to `webrpg` (idempotent), recreates
   the containers and health-checks both. The secrets (Telegram bot token, `Bot:InternalSecret`, `Jwt:Secret`, the `Engagement:*` settings) come from
   `dotnet user-secrets` into the script's environment only: never print, paste or write any of them anywhere. A missing or short `Jwt:Secret` is
   generated and stored by the script (the server refuses to start without a good one); that publish logs every player out once, so say so in the report.
5. **Report** in one or two lines: the commit published, "server :5000 up, client :8080 up, telegram login enabled", and anything the script warned about.

## Other actions

- Rollback: `powershell -File release/publish.ps1 -Rollback` (previous images; migrations stay applied, so only roll back across commits whose
  schema the old server still understands, otherwise say so).
- Status: `powershell -File release/publish.ps1 -Status`.
- Players on the old release are disconnected for a few seconds when the server container is recreated; the game keeps no state outside Postgres.

## Gotchas

- A container is only as new as the committed `develop`: an edit not committed is not in release. The client build id in the debug panel shows the commit.
- The root `docker-compose.yml` (postgres) is untouched and must keep running: never `docker compose down` it, never `--remove-orphans` on the release project.
- Postgres (root `docker-compose.yml`) is published on `127.0.0.1:5432` only: reachable from this PC, not from the LAN; the release server uses the docker network.
- Port 5000 belongs to the release server now: the old `server` launch config (dev server on 5000) would clash; use `server-test` on 5099 for development.
- Maps for the release are the committed ones (`shared/maps/dion_world`): baked tiles that are only on disk (untracked) are not published.
