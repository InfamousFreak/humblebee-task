# ApiaryField - Android (React Native CLI, bare, Android only)

## Setup
1. Install Android Studio (SDK 35+, platform-tools, an emulator image), JDK 17, Node >= 22.
2. Set `ANDROID_HOME` (e.g. `%LOCALAPPDATA%\Android\Sdk`) and add `platform-tools` to PATH.
3. `npm install`
4. Edit `src/config.ts` -> `API_BASE_URL` (emulator: `http://10.0.2.2:4000`; device: `adb reverse tcp:4000 tcp:4000`).
5. `npm start`, then `npm run android`.
6. Release: `cd android && gradlew assembleRelease` (R8 + resource shrinking + per-ABI APKs, no universal APK).

## Architecture
- **SQLite (op-sqlite)**: apiaries, hives, inspections, hive_movements, media, sync_outbox. Versioned migrations.
- **Atomic writes**: each mutation writes the domain row and its outbox row (`client_tx_id` UUID + `base_version`) in one transaction.
- **UPDATE ops send only changed fields**, so the server can auto-merge disjoint edits.
- **Media**: captured, resized (1280px, q70), moved to `DocumentDirectoryPath/media`. One DB row per photo.
  Per-photo state means a retry skips photos already `SYNCED` (photo #1 is never re-uploaded). Server upload is `PUT /api/media/:id` (idempotent).
- **Sync** (`src/services/sync.ts`): single-flight; media first, then `POST /api/sync/batch`; per-item 200/409/422 outcomes.
  Triggers: connectivity regained, app foreground, and a boot-persistent background task (react-native-background-fetch, >=15 min, battery-not-low). No GPS polling and no timers.
- **GPS**: one `getCurrentPosition` per explicit action with timeout (`CONFIG.GPS_TIMEOUT_MS`).
- **Local summary**: deterministic rules (`src/services/summary.ts`); server LLM brief is attached to the inspection on sync.

## Wire contract expected from the backend
`POST /api/sync/batch` `{device_id, agent_id, operations:[{client_tx_id, op, entity, entity_id, base_version, payload, client_timestamp, gps}]}`
-> `{results:[{client_tx_id, status: 200|409|422, version?, brief?, message?}]}`.
