# Apiary Field Operations

Offline-first Android app, sync backend and web admin portal for commercial beekeeping teams.

| Folder | What it is |
|---|---|
| `android-app/` | React Native CLI (Android only): SQLite, outbox, media queue |
| `backend/` | Express + MongoDB: idempotent sync, conflicts, geospatial, grounded briefs, audit |
| `web/` | React (Vite) admin portal: map, conflict queue, audit and harvest ledger, shift brief |

Requires Node 20.19+ (tested on 22.16), JDK 17 and the Android SDK.

## Backend
```bash
cd backend
npm install
cp .env.example .env     # optional
npm run db               # terminal 1: local MongoDB on 27017 (or set MONGODB_URI)
npm start                # terminal 2: API on :4000
npm run seed             # optional: DEMO data, run once against an empty database
npm test                 # Jest + Supertest + mongodb-memory-server
```
The first `db` or `test` run downloads a large MongoDB binary into `backend/.mongo-cache`.

## Web portal
```bash
cd web
npm install
npm run dev              # http://localhost:5173, proxies /api to :4000
```

## Android
```bash
cd android-app
npm install
npm start                # terminal 1: Metro
adb reverse tcp:8081 tcp:8081
adb reverse tcp:4000 tcp:4000   # the app talks to localhost:4000
npm run android
```

## Design notes
- **Idempotency:** `client_tx_id` is the unique `_id` of a ledger collection; a replay returns the stored result.
- **Concurrency:** each hive field records the version that last changed it. Disjoint edits merge; same-field edits return 409 and go to the admin queue. Writes are guarded by the document version.
- **Honey totals:** summed from per-inspection rows, never incremented, so retries cannot inflate them.
- **Briefs:** built from stored records only. Missing or stale (over 10 days) layers are reported as `data_gaps`. `ANTHROPIC_API_KEY` is optional; without it a template generator is used.

## Known limitations
- The API and admin portal have **no authentication**. Do not expose them to a public network.
- LLM summary text is checked for citations, not for factual accuracy; the claim list is built directly from records.

## Testing aids
- **Photo upload failure:** start the API with `FAIL_MEDIA_UPLOAD=2` (in `backend/.env`). The 2nd photo upload after startup fails once; syncing again sends only the photos not yet uploaded. Clear it afterwards.
- **Release APK:** `cd android-app/android && ./gradlew assembleRelease`. Release builds allow plain HTTP to `localhost` and `10.0.2.2` only (`app/src/main/res/xml/network_security_config.xml`); add a LAN IP there to test over Wi-Fi.

## LLM brief
Set `GEMINI_API_KEY` (or `ANTHROPIC_API_KEY`) in `backend/.env`. LLM text is used only if every claim keeps its record ID and date; otherwise the template is shown. The check covers citations, not whether each sentence is accurate.
