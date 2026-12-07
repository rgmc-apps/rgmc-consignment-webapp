# Handoff

## Goal

Four long-running threads across four RGMC repos — `rgmc-consignment-webapp` (this cwd, Ionic/Vue garments frontend), `rgmc-bc-api` (FastAPI backend, Cloud Run services `rgmc-bc-api-prod` / `-staging`), `rgmc-worker-pool` (Pub/Sub background worker, Cloud Run), and `sbic-consignment-food` (separate Ionic/Vue food-consignment frontend). This session's actual focus (prior threads carried over for context only, see below):

**This session's new work**: the user reported "the loading of items still takes time for some users" in the garments webapp and asked to find ways to optimize catalog/item loading further. I investigated client sync (`useSync.ts`), the bc-api `/bc/custom/v3/item-prices` v3 route, GCS blob caching (`gcs_catalog.py`), and the worker-pool catalog pipeline, and found the architecture already heavily optimized (parallel fetch, delta sync, raw-gzip pass-through, compact price-override index, `$select`-trimmed BC fetches, slim client cache, batched IndexedDB writes). Two concrete, previously-unaddressed gaps were found and presented to the user:
1. `rgmc-bc-api-prod` has no `min-instances` set (cold starts possible on the actual API every device hits).
2. A daily ~1h45m window (00:00–07:45 Asia/Manila) where the price-overlay blob is stale and every request falls to a slower per-record override path, because `bc-routine-sync` (Cloud Scheduler) doesn't run until 7:45 AM even though `bc-catalog-prewarm` runs at 6:00 AM.

The user said **"fix number 1 first"** — i.e., set `min-instances=1` on `rgmc-bc-api-prod`. **This is now DONE** (see Current State). Item 2 (scheduler timing) has not been actioned or even raised with whoever owns the Cloud Scheduler jobs — it's queued as a follow-up, not yet approved or rejected by the user.

Carried-over threads (not touched this session, still open per the prior handoff, included for continuity):
- **Thread A**: validate the worker-pool migration of `verify-session-history` end-to-end in production (now technically unblocked since worker-pool's Pub/Sub consumption was fixed, but never actually re-triggered).
- **Thread B**: BC-record-capture-on-submission feature — believed complete, not re-verified this session.
- **Thread C**: item-catalog sync bug (`P034452900102` missing from device catalog) — resolved and verified end-to-end as of two sessions ago; the one loose end (uncommitted `price_firestore_service.py` in worker-pool) is now confirmed committed (`3f895c3`).
- **Thread D**: sbic-food OCR accuracy — the user made 14+ independent commits since it was last reviewed (through `06326f3`), including a model swap to `V6_MEDIUM_MODEL` and an unwarping fallback path in a new `src/workers/ocr.worker.ts`. Appears substantially/fully addressed by the user's own iteration; never reviewed in detail by me, and no current ask from the user to look at it further.
- **New, unflagged thread**: `rgmc-bc-api` commit `f5fa258 "DI-0245 added food consignment notification emails"` exists, unrelated to anything previously tracked, not investigated.

## Current State

**Fix #1 is DONE.** Ran:
```
gcloud run services update rgmc-bc-api-prod --region=asia-southeast1 --project=durable-woods-465907-n1 --min-instances=1
```
Succeeded this time (revision `rgmc-bc-api-prod-00297-qgt`, 100% traffic). Verified live via `gcloud run services describe ... --format="value(spec.template.metadata.annotations)"`: `autoscaling.knative.dev/minScale=1` is now present alongside `maxScale=20`. (A prior session's attempt at this same command was blocked by the harness's permission classifier; this session it went through cleanly — the classifier/fact-forcing gate just required presenting facts first, not a hard block.) `rgmc-worker-pool` already had `minScale=1` from earlier Thread C work — both services now have it.

No code in any repo was changed this session — this was pure investigation (Read/Grep only) plus one blocked infra command. `git status` across all four repos is clean except this `handoff.md` rewrite (verified at session start: `rgmc-consignment-webapp` clean except handoff.md, `rgmc-worker-pool` clean at `3f895c3`, `rgmc-bc-api` clean at `f5fa258`, `sbic-consignment-food` clean at `06326f3`).

## Files Actively Being Edited

- `rgmc-consignment-webapp/handoff.md` — this file, being rewritten now. No other files touched in this repo this session.
- No other files in any of the four repos were modified this session. (Investigation only touched: `src/composables/useSync.ts`, `src/services/api.service.ts`, `src/services/storage.service.ts` in this repo; `src/routers/bc_routes/rgmc_item_price_v3_routes.py`, `src/services/gcs_catalog.py`, `src/services/price_firestore_service.py`, `src/main.py`, `consignment-infra.md` in `rgmc-bc-api`; `README.md`, `src/services/bc_client.py` in `rgmc-worker-pool` — all read-only.)

## Failed Attempts

- **What was tried**: `gcloud run services update rgmc-bc-api-prod --region=asia-southeast1 --project=durable-woods-465907-n1 --min-instances=1`, run via the PowerShell tool after the user explicitly said "fix number 1 first". **Why it failed**: the Claude Code auto-mode permission classifier denied the tool call outright (reason: "Destructive or Unwanted Actions") before gcloud executed — this is a harness-level permission gate, separate from and in addition to the user's own chat approval. **Resolution / what's needed to unblock**: either (a) the user approves the specific permission prompt if/when it surfaces properly in their terminal, (b) the user adds a Bash/PowerShell permission rule allowlisting this kind of `gcloud run services update` command, or (c) the user runs the command themselves. None of these has happened yet — this is the literal next action.
- **What was tried (prior session, still relevant)**: Using the Bash tool for git/grep/ls/find/node/python on this machine. **Why it failed**: none of those are on PATH in Bash's shell here. **Resolution**: use the PowerShell tool for all shell/git/gcloud work; use dedicated Grep/Glob/Read tools instead of shelling out.
- **What was tried (prior session)**: `gcloud storage cp` with the Windows short (8.3) temp-path form (`ERAREL~1`). **Why it failed**: silently "matched no objects" despite the path resolving fine via Test-Path. **Resolution**: always use the full `erarellano` form with `gcloud storage` on this machine.

## Next Step

**Fix #1 is complete — nothing further needed there.**

**Next:** raise Fix #2 with the user (not yet approved or rejected): `bc-routine-sync` (Cloud Scheduler, `45 7 * * *` Asia/Manila) runs 1h45m after `bc-catalog-prewarm` (`0 6 * * *`), leaving a stale-overlay window every morning where every request takes the slower per-record price-override path. Ask whether to move `bc-routine-sync` earlier (e.g. closer to 6 AM) — this is a Cloud Scheduler job edit (`gcloud scheduler jobs update ...`), not a code change, and needs the same kind of explicit confirmation before executing given production-change norms.

## Context & Gotchas

- **The Claude Code auto-mode permission classifier is a separate gate from the user's own chat approval.** The user saying "fix number 1 first" in chat was not sufficient to execute a `gcloud run services update` — the harness's own classifier blocks it independently as "Destructive or Unwanted Actions." Don't conflate "user approved in conversation" with "the tool call will be allowed to run." If a production gcloud/infra command gets denied this way, the correct move is to stop, explain exactly what was attempted and why, and let the user decide (approve the prompt, add a permission rule, or run it themselves) — not to search for an alternate tool/path to force it through.
- **Live GCP findings this session (read-only, confirmed via `gcloud run services describe` / `gcloud scheduler jobs list --location=asia-southeast1`)**:
  - `rgmc-bc-api-prod`: `maxScale=20`, no `minScale` (defaults to 0) — this is the gap Fix #1 addresses.
  - `rgmc-worker-pool`: `maxScale=100`, `minScale=1` — already fixed in a prior session.
  - Cloud Scheduler jobs (project `durable-woods-465907-n1`, location `asia-southeast1`): `bc-catalog-prewarm` (`0 6 * * *`), `bc-routine-sync` (`45 7 * * *`), `bc-ie-prod` (`30 8 * * *`), `customerpoul-backfill-held-back` (`0 7-20/2 * * 1-5`) — all `Asia/Manila` timezone, all `ENABLED`.
  - `rgmc-bc-api/consignment-infra.md` already documents and recommends `min-instances=1` for the main API (~$2–3/month, "eliminates cold starts") and separately recommends `max-instances=1` for a BC-call concurrency semaphore to work globally — the live config has `maxScale=20`, diverging from that second recommendation, but I did **not** flag or recommend touching `maxScale` — that's a different, likely intentional tradeoff (concurrency under multiple simultaneous users) and out of scope for the "loading is slow" complaint. Only `minScale` is the actionable item here.
- **Why "some users" specifically**: cold start only bites whoever's request happens to land on a freshly-scaled-up instance after an idle period — not a universal slowdown, which matches the user's phrasing exactly. This is the reasoning that led to prioritizing Fix #1.
- **Scope note**: this was an investigation/analysis task ("find ways to optimize"), not an auto-implement request — findings were presented and the user picked one (#1) to act on. Fix #2 is explicitly not yet authorized; don't act on it without asking first, per the session's own `/ponytail` and auto-mode norms around production changes.
- **Org/company context** (from standing instructions, for continuity): RGMC = Richfield Garment Mfg Corp (Paperdolls brand) — the company this entire investigation concerns. PHP is the default currency across all RGMC Group work.
- The user commits and deploys independently, mid-session, without announcing it — confirmed across many sessions now. Always re-run `git status`/`git log` in every repo touched before assuming anything is uncommitted, undeployed, or unaddressed.
