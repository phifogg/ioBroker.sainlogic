# ioBroker.sainlogic — Improvement & Bugfix Tracker

Assessment baseline: `v1.3.0` (`npm run lint` passes; `npx tsc --noEmit` fails with 13 errors; `npm test` fails on `mocha --opts`).

---

## P0 — Immediate Bugs & Broken Test Runner

- [x] **Fix broken Mocha test runner**
  - `package.json` (`test:js`) runs `mocha --opts test/mocha.custom.opts`, which fails with `SyntaxError` on modern Mocha.
  - Replace `test/mocha.custom.opts` with `.mocharc.json` (or CLI flags) and update `package.json`.
- [x] **Fix `gw_address` undefined check in Scheduler**
  - Add `"gw_address": ""` to `native` in `io-package.json`.
  - Change `if (this.gw_address != '')` in `lib/scheduler.js` to `if (this.gw_address)` so `undefined` does not trigger `http://undefined/get_iot_device_list` on every tick.
- [x] **Fix typos & swapped metadata in `lib/constants.js`**
  - Fix `uvi_time` mapping: `scheduler: 'ivu_time'` → `'uvi_time'` (line 1037).
  - Fix `Get Daily Min Data` parser: `.uint16('pressurerl')` → `'pressurerel'` (line 2866).
  - Add missing `DATAFIELDS` definition for `heatindex` (parsed in `Get Current Data` and `Get Max Data`).
  - Fix swapped metadata between `depth_ch` (distance in `mm`, lines 2261–2278) and `ldsbatt` (battery voltage in `V`, lines 2280–2297).
- [x] **Fix inverted rain unit-conversion constants (`lib/constants.js`)**
  - Lines 11–12 swap the formulas (`mm_to_inch` multiplies by `25.4`; `inch_to_mm` divides by `25.4`). Rename/correct formulas and review rounding precision for inches (`roundTo(..., 1)` truncates small rainfall like `1 mm` = `0.04 in` to `0`).
- [x] **Guard unmapped attributes in `main.js` (`setStates`)**
  - Check `my_attr_def.length` before accessing `my_attr_def[0].unit_config` (lines 352–361) to prevent `TypeError` on unknown fields.
- [x] **Fix `Listener` WU forwarding & `forward_url` safety (`lib/listener.js`)**
  - Do not attach internal `last_listener_update` to the query object forwarded via `searchParams` in `PROT_WU` (lines 73, 84).
  - Wrap `new URL(this.forward_url)` in `try/catch` (lines 82, 117) so an invalid configured URL does not throw inside request handling.
- [x] **Fix `Gateway` event-listener leak & unconverted value bug (`lib/gateway.js`)**
  - Move `this.adapter.on('stateChange', ...)` out of `Gateway.run()` (line 30), which currently registers a new listener on every scheduler interval.
  - Pass converted `myobj[c_id]` instead of raw `json_data[name]` to `verify_datapoint` (lines 101–106).

---

## P1 — Reliability, Concurrency & Networking

- [x] **Eliminate async races & per-packet DB lookups in `main.js`**
  - Refactor `verify_datapoint`, `checkUnit`, and `migrateTemperatureDatapoints` to pure `async/await` (`getObjectAsync`, `setObjectNotExistsAsync`, `getStateAsync`, `setStateAsync`, `extendObjectAsync`).
  - Eliminate the race where `checkUnit` asynchronously reads/writes the old state value while `verify_datapoint` writes the new value.
  - Cache known/initialized datapoint IDs in memory instead of calling `getObject` for every field on every incoming update.
  - Re-subscribe writable states (`subscribeStates`) on adapter startup for already-existing objects, not only during object creation.
- [x] **Fix `Listener` regex matching & HTTP hardening (`lib/listener.js`, `lib/constants.js`)**
  - Replace `DATAFIELDS.filter(...)` + shared `element_index` mutation in `Listener.extract_values` (lines 189–196) with `.find()` or a deterministic matcher so later matches cannot overwrite `element_index`.
  - Anchor channel regexes in `lib/constants.js` with `$` where missing (e.g., `^soilmoisture([0-9]*)`, `^soilad([0-9]*)`, `^wh80batt([0-9]*)`).
  - Replace deprecated `url.parse()` (line 62) with WHATWG `new URL(...)`.
  - Enforce a maximum POST body size in `PROT_EW` (lines 101–105).
  - Verify `admin/jsonConfig.json` `listener_ip` default (`"listenOnAllPorts"`, line 27) vs `""` / `"0.0.0.0"` so `webServer.listen` cannot fail with `ENOTFOUND`.
  - Await `webServer.close(callback)` in `onUnload` (`main.js` line 433) so shutdown waits for the socket to close cleanly.
- [x] **Harden `Scheduler` TCP handling (`lib/scheduler.js`)**
  - Buffer incoming TCP chunks instead of assuming each `data` event contains one complete response frame.
  - Add a socket/request timeout and guard `this.activeCalls.length === 0` in `client_connect()`.
- [x] **Pre-compile `expr-eval` expressions**
  - Compile conversion formulas once at module/adapter startup instead of instantiating `new Parser()` in `toDisplayUnit`, `checkUnit`, `Listener.extract_values`, and `Scheduler.updateIODataStore`.
- [x] **Complete or clean up `Gateway` & choice-action stubs**
  - Replace/implement `TODO` stubs in `handleChoiceChange` / `executeChoiceAction` (`main.js` lines 221–254) for `water_action`, or cleanly gate/remove unfinished write handling.
  - Erledigt: `water_action` ist read-only; Schreib-/Subscribe-Logik (`onStateChange`, `handleChoiceChange`, `Gateway.onStateChange`) entfernt. Bestehende Objekte bekommen `write: false` beim ersten Update.

---

## P2 — Testing, Type Safety & Maintainability

- [x] **Build real unit test coverage**
  - Replace the dummy test in `main.test.js` with unit tests for:
    - `lib/constants.js` integrity (`COMMANDS` ↔ `DATAFIELDS` parity, valid regexes, valid `units`).
    - `Listener.extract_values` (Wunderground & Ecowitt payloads, multi-digit channels like `soilmoisture12`, unmapped keys).
    - `Scheduler` binary response parsing and `timestamp_convert`.
    - `toDisplayUnit` / `checkUnit` unit conversions and migrations.
  - Stand: Großteil bereits mit P0/P1 umgesetzt (`main.test.js`, `constants.test.js`). Binär-Frame-Tests mit echten Stations-Frames in `limits.test.js`.
- [x] **Fix TypeScript (`checkJs`) errors & enforce in CI**
  - Resolve all 13 `npx tsc --noEmit` errors across `lib/gateway.js`, `lib/listener.js`, `lib/scheduler.js`, `main.js`, and `main.test.js`.
  - Add a `check:ts` script to `package.json` and run it in `.github/workflows/test-and-release.yml`.
  - Erledigt: `DataField`-Typedef in `lib/constants.js`, Mocha-Typen in `tsconfig.json`, `check:ts` läuft im `check-and-lint`-Job (seit #389 als `npm run check`, Default der Testing-Action).
- [x] **Tighten `min`/`max` limits & reject station sentinel values (`lib/constants.js`)**
  - Live test against an EasyWeatherV1.7.6 station (2026-11-27) stored placeholder values because they lie within the current limits:
    - `weather.maxvalues.absolut.UVraw` = `65535` (`0xffff`, limit `max: 100000`)
    - `weather.maxvalues.absolut.solarradiation` = `300000` lx (raw `0x002dc6c0`, limit `max: 300000`)
    - `weather.current.totalrainin` = `6000` mm (raw `0x0000ea60` = 60000, no `max` defined)
  - Set realistic limits (e.g. `UVraw` ≤ 20000, `solarradiation` < 200000 lx) or explicitly treat `0xffff` / `0xffffffff` as "no value".
  - Check whether `totalrainin` = 60000 is a station counter cap or a real value; add a `max` if needed.
  - Review all `DATAFIELDS` without `min`/`max`.
  - Stand (2026-11-28):
    - [x] Scheduler verwirft „kein Wert“-Platzhalter (alle Bits gesetzt je Feldbreite, z. B. `0xffff` bei `uint16`).
    - [x] `UVraw` max 20000, `solarradiation` max 200000 lx; neu: `last24hrain` 1500, `yearlyrain_piezo` 20000, `vpd` 100 hPa.
    - [x] Grenzwerte werden in die Anzeigeeinheit umgerechnet (Prüfung + `common.min/max`) – vorher wurden z. B. bei °F alle Werte > 80 °F verworfen; bestehende Objekte bekommen aktualisierte Grenzen.
    - [x] Neue Datenpunkte werden direkt mit der konfigurierten Anzeigeeinheit angelegt.
    - [x] `totalrainin`: Station liefert seit Dez. 2025 unverändert `0xea60` (6000 mm), obwohl ~1060 mm gefallen sind → eingefroren/gedeckelt. Entscheidung: nur großzügiges `max: 100000` mm, Wert 6000 wird weiter angezeigt.
    - Hinweis: bereits gespeicherte Fehlwerte (z. B. `maxvalues.absolut.solarradiation` = 300000) bleiben stehen, bis ein gültiger Wert kommt.
- [x] **Deduplicate `lib/constants.js`**
  - Extract shared unit-definition presets (`TEMP_UNITS`, `RAIN_UNITS`, `PRESSURE_UNITS`, `WIND_UNITS`, `SOLAR_UNITS`) to reduce file size (~2,872 lines) and prevent copy-paste drift (e.g., `"Rainrate (Daily)"` reused for `eventrain`/`hourlyrain`/`dailyrain`, `weather.info` vs `info` channels).
  - Align unit options across `io-package.json`, `admin/jsonConfig.json`, and `lib/constants.js` (`mmHg` in `constants.js` vs `jsonConfig.json`; unused `unit_uv` in `io-package.json`).
  - Erledigt: 32 Inline-`units`-Blöcke → eingefrorene Presets (`RAIN_UNITS`, `TEMPERATURE_UNITS`, `PRESSURE_UNITS`, `WINDSPEED_UNITS`, `SOLAR_UNITS`); `eventrain`/`hourlyrain`-Namen korrigiert; `mmHg` im Admin wählbar; `unit_uv` entfernt (`UVraw` feste Einheit); inHg mit 2 Nachkommastellen, `mmHg_to_hPa` präzisiert; Konsistenztests für Admin ↔ `io-package.json` ↔ `constants.js`.
  - Bewusst nicht geändert: `soilbatt` liegt in `weather.info` statt `info` – Kanalwechsel würde Datenpunkte bestehender Installationen verschieben.
- [x] **Repository & documentation cleanup**
  - Remove legacy `admin/index_m.html_old`.
  - Clean up `package.json` (`"contributors": [{ "name": "tbd" }]`, unused `@types/gulp`).
  - Update `README.md` (remove dead `david-dm.org` / `nodei.co` badges, fix `EFWS290` typo, document Ecowitt protocol & Gateway support).
  - Erledigt: zusätzlich Units-Abschnitt, CI-Badge, Tippfehler, WORK-IN-PROGRESS-Changelog für die P2-Änderungen.

---

## P3 — Field Mapping & State Editor

Background (live instance, 2026-11-28): 98 states, only 38 updated within 24 h. States are already created lazily on the first value, but are never cleaned up, every field the station sends gets a state, and unknown keys are only logged (`No datafield definition found`) and dropped — new sensors always need a release.

Building blocks available in jsonConfig (admin >= 7.6.20): `table` (rows in `native`, filter/sort, CSV import/export), `sendTo` with `useNative: true` (adapter answers via `onMessage`, result is merged into the form), `selectSendTo` / `autocompleteSendTo`, `custom` (React component, needs own build pipeline).

- [x] **Phase 1: field registry, enable/disable, cleanup**
  - Record every received key (protocol, raw key e.g. `soilmoisture12` / `tempf`, sample value, last seen, mapped DATAFIELD or `unmapped`) and persist it in a state (e.g. `info.fields`).
  - Enable `messagebox` in `io-package.json` and implement `onMessage` (currently commented out in `main.js`).
  - Mapping table in `admin/jsonConfig.json`, one row per protocol + raw key (WU and Ecowitt use different keys); rows only store overrides, missing rows = current behaviour (backwards compatible).
  - Mode switch: "create all known fields" (default, as today) vs. "only fields listed in the table".
  - Group switches for `current` / `maxvalues` / `minvalues` / `daily` channels instead of single rows.
  - `sendTo` button "Load fields from station" fills the table from the registry.
  - Cleanup: list disabled states and states not updated for X days, delete after confirmation (`delObjectAsync`); warn that history data and scripts are bound to the old ID.
  - Split into 3 PRs: (a) registry + `onMessage`, (b) table + mode/group switches + "Load fields" button, (c) cleanup. Table rows keyed by source (`wunderground` | `ecowitt` | `scheduler` | `gateway`) + raw key; scheduler uses the binary field name.
  - [x] (a) `lib/fieldregistry.js`: every received key → `info.fields` (debounced, max. 1 write/min, flushed on unload); entry `{ source, key, datafield, targets, sample, firstSeen, lastSeen }`, `sample: null` for "no value" (`-9999` / `0xffff…`), credentials (`ID`, `PASSWORD`, `PASSKEY`) redacted; unmapped keys logged once; `messagebox` + `onMessage` command `getFields`.
  - [x] (b) mapping table, mode switch, channel group switches, "Load fields from station" button (renamed to "Load received fields" in (c): the station is not queried).
    - `lib/fieldfilter.js`: precedence group switch → table row → mode; filter applied in listener / scheduler / gateway after the registry records the key (disabled fields stay visible in `info.fields`). `info.last_listener_update` is always written.
    - Group switches only for `weather.current`, `weather.daily`, `weather.info`: max/min channels are written only by the scheduler and already switched by `ws_getmax` / `ws_getmin` / `ws_getmaxdaily` / `ws_getmindaily`.
    - Upload protocol parameters (WU `ID` / `PASSWORD` / `action` / `realtime` / `rtfreq`, EW `PASSKEY`) are recorded with `protocolKey: true`, not logged as unmapped and left out of the table. WU `dateutc` now mapped to `info.dateutc` (found in the first live `info.fields`, 2026-12-05).
    - "Load fields" sends the unsaved table + mode via `jsonData`; new rows are enabled in mode `all`, disabled in mode `table`. Info columns (datapoint, target states) are read-only and stored in `native.field_table`.
    - After the first live test: table is fixed (`noDelete`, only "Active" editable; this also hides CSV import), "States" renamed to "Target states" (admin's own translation "Zustände" won), last value / last received removed from the table (stale snapshots in the config; still in `info.fields`).
  - [x] (c) cleanup of disabled / stale states.
    - `lib/cleanup.js`: reasons `switched_off` (group switch, field table / mode via registry targets, max/min channels whose scheduler command or the scheduler is off), `stale` / `never_updated` (`state.ts` older than `cleanup_days`, default 30), `unknown` (no DATAFIELD for the last ID segment). `io-package.json` instance states are never listed.
    - Tab "Cleanup": search button → `native.cleanup_list` (useNative), delete button with warning `confirm`; states with `common.custom` (history, lovelace, …) not preselected. Delete re-runs the search and deletes only selected rows that are still obsolete (`delObjectAsync`), also clears `knownDatapoints`.
    - Dry run against the live instance (2026-12-06): 74 of 100 states found (48 switched off max/min, 25 stale since 2024/2025, `info.battery_status` unknown), none with history.
    - Column "State ID" instead of "State": admin translates "State" itself ("Zustand").
- [x] **Guide for the tabs "Fields" and "Cleanup"** (`docs/de`, `docs/en`, linked from both tabs; German link only for system language de)

- [x] **Phase 2: map unknown keys**
  - Map unmapped WU/Ecowitt keys to own states with type (number/string), unit and a conversion chosen from the existing formulas (in→mm, °F→°C, mph→km/h, …) instead of free-text expressions.
  - Decisions: own channel `weather.custom.<key>` (no collision with fields built in later; a built-in field always wins); conversion by a "kind" that uses the unit presets and display units of the built-in fields.
  - [x] (a) #408 `lib/customfields.js`: kinds + `suggestCustomField` (key suffix, sample), suggestion stored in `info.fields` and recomputed on load.
  - [x] (b) #409 tab "Custom fields" (`native.custom_fields`, "Load unknown fields"), listener writes active rows, `setStates` checks custom definitions first, cleanup knows `weather.custom`; #410 unit autocomplete (fixed units of the built-in fields, free text, only for "Number"), built-in PM units `ug/m3` → `µg/m³`.
  - [x] (c) #411 guide section, issue form `new_field.yml`, report link in the tab.
  - Live test (2026-12-06): station sends no unknown key; one WU test request with `soiltempf` / `AqPM2.5` created `weather.custom.soiltempf` = 10 °C and `weather.custom.AqPM2_5` = 8 µg/m³.
  - Follow-ups of the cleanup tab: #406 select / deselect all, #407 the days threshold applies to every reason.
- [x] **Phase 3: React field editor / custom target IDs**
  - Allow custom target state IDs; ioBroker has no rename, so a changed ID creates a new state — migration hint in the UI, validate against `FORBIDDEN_CHARS` and keep inside the adapter namespace.
  - Custom React component (`custom` jsonConfig type) only if the table turns out to be too limited.
  - Decisions: admin >= 8, `src-admin/` with vite + module federation (like ioBroker.ping), build output committed in `admin/custom/` (`npm run build:admin`, the URL carries a build hash); custom target IDs only for custom fields.
  - [x] Step 1 #418 / #419: read-only overview of `info.fields` (status, target, live value, grouped, search / filter).
  - [x] Step 2a #420 / #421: switch per row (`native.field_table`), field table and "Load received fields" removed, fields not received any more listed.
  - [x] Step 2b #422: custom fields in the overview (switch, dialog for kind / unit), tab "Custom fields" removed.
  - [x] Step 3 #423: custom target states for custom fields (`checkCustomFieldId`, `RESERVED_CHANNELS`), cleanup knows them.
  - [x] Step 2c: guide and screenshots updated.
  - Open: CI does not build `src-admin/` or run `npm run check:admin`; a stale `admin/custom/` is only caught by the build-hash test.

---

## Backlog

- [ ] **Sentry error reporting**
  - Use the ioBroker Sentry plugin (`@iobroker/plugin-sentry`, ships with js-controller) so uncaught exceptions and unhandled rejections of the adapter are reported automatically.
  - Request a Sentry DSN for the adapter from the ioBroker team (sentry.iobroker.net) or use an own Sentry project.
  - Add `common.plugins.sentry` with `dsn` to `io-package.json`; optionally set `pathWhitelist` / `errorBlacklist` to filter noise (e.g. `EADDRINUSE` from a wrongly configured listener port, `ECONNREFUSED` / timeouts from an unreachable station).
  - Report caught errors that indicate bugs (e.g. in `verify_datapoint`, `Scheduler` frame parsing) via `this.getPluginInstance('sentry')?.getSentryObject()?.captureException(err)`; do not report expected network or configuration errors.
  - Add the mandatory Sentry notice to `README.md` (what is reported, how to disable it via the `iobroker plugin disable sentry` / admin host settings).
  - Done on `feat/sentry`: `lib/sentry.js` (`reportError`, no-op without plugin) called in `verify_datapoint` catches (main, gateway), `onMessage`, `onUnload`, listener start; README notice. Scheduler parse errors are not reported (they mean "wait for more TCP chunks").
  - Open: DSN and `common.plugins.sentry` in `io-package.json`.

---

## CI / GitHub Automations

- [x] **Harden `test-and-release.yml` concurrency & permissions**
  - Restrict `cancel-in-progress` to `github.event_name == 'pull_request'` so `master` / tag deploys cannot be cancelled mid-run.
  - Set `permissions: contents: read` at workflow top level (with `contents: write` / `id-token: write` scoped only to `deploy`).
- [x] **Add TypeScript check (`tsc --noEmit`) to CI**
  - Add `check:ts` in `package.json` and run it in `check-and-lint` once the 13 `tsc` errors are resolved.
- [x] **Make `automerge-dependabot.yml` options explicit**
  - Set `wait-for-checks: 'true'` and `merge-method: 'squash'` explicitly in `.github/workflows/automerge-dependabot.yml`.
- [x] **Group Dependabot updates in `.github/dependabot.yml`**
  - Add `groups` for `development` dependencies and `github-actions` to cut down on individual PRs and CI matrix runs.
- [x] **GitHub repo settings & branch cleanup (manual in GitHub UI)**
  - Add a Ruleset / Branch Protection on `master` requiring `check-and-lint` and `adapter-tests` (0 required approvals, admin bypass enabled for `npm run release`).
  - Enable **Automatically delete head branches** in Repo Settings → General and clean up stale remote `dependabot/*` / old feature branches.
  - Erledigt (2026-11-28): bestehende Branch Protection auf `master` um Pflicht-Checks ergänzt (`check-and-lint` + 9× `adapter-tests`, nicht strict, Admins nicht erzwungen → `npm run release` kann direkt pushen); Auto-Delete aktiv; gemergte Branches gelöscht (`WFC01` bewusst behalten).

