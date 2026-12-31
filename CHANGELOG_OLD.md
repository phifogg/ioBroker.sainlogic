# Older changes
## 2.0.0 (2026-12-06)
- New tab 'Fields': choose which fields are written (all known fields or only fields enabled in a table), switch off whole channel groups and load the received fields into the table
- New tab 'Custom fields': fields the adapter does not know yet can be written to own states in `weather.custom`, with a kind (temperature °F, rain in, pressure inHg, wind mph, solar W/m², humidity, number with unit, text) that follows the display units like the built-in fields; units for numbers can be picked from the units of the built-in fields or entered freely
- New tab 'Cleanup': find and delete states that are switched off, outdated or no longer defined and were not updated for a given number of days; buttons to select or deselect all states of the list
- New state `info.fields` lists every field received from the station, including fields the adapter does not support yet, with a suggestion how to store them
- Guide for the tabs 'Fields', 'Custom fields' and 'Cleanup' in English and German (`docs/`), linked from the admin; issue form for reporting new fields, linked from the tab 'Custom fields'
- Admin settings are translated into all languages; unused translation keys of the old admin page removed
- Particulate matter states (`pm25_co2`, `pm10_co2`, `pm25_24h_co2`, `pm10_24h_co2`) use the unit `µg/m³` instead of `ug/m3`; existing states are updated with their next value
- Wunderground protocol: the station time (`dateutc`) is now written to `info.dateutc` like for Ecowitt
- Display unit mph now uses the exact factor 1.60934 like the listener conversion
- (@GermanBluefox) The used listener port is reported to js-controller 8, which warns when a port is used twice
- Removed the unmaintained `expr-eval` dependency (security alerts without a fix); unit conversions are plain functions now

## 1.6.1 (2026-12-04)
- Removed empty min/max limits stored by 1.3.0 (e.g. `soilad`), which caused "greater than max null" warnings on every update (#395)
- Raised the solar radiation plausibility limit to 250000 lx so real readings above 200000 lx are accepted; the saturated value 300000 lx is still rejected (#395)

## 1.6.0 (2026-11-30)
- Updated binary-parser to 3.0.0; Node.js 22.12 or newer is required now
- Listener: values the station reports as -9999 for sensors that are not connected are discarded instead of producing warnings on every update (#171)

## 1.5.0 (2026-11-28)
- Fixed values being rejected as out of range when a non-default display unit is used (e.g. temperatures above 80 °F, wind speeds above 1000 fpm). Limits are now converted to the display unit and updated on existing datapoints, also when the unit setting is changed
- Scheduler: values the station reports as "no value" (e.g. UV raw 0xffff) are discarded
- Tightened plausibility limits for UV raw and solar radiation, added limits for 24h rain, yearly piezo rain, total rain and VPD
- New datapoints are created with the configured display unit right away
- mmHg can now be selected as pressure unit; inHg is shown with 2 decimals
- Fixed names of event and hourly rain datapoints
- Removed the unused UV unit setting
- Type checking (tsc) is now part of CI

## 1.4.0 (2026-11-28)
- #379 Added WS3900A Ecowitt listener fields: rain of the last 24h (last24hrain), VPD, console battery voltage, heap and interval
- Added heat index (heatindex) to current and max values in scheduler mode
- Fixed missing scheduler values: time of daily max UV index (uvi_time) and daily min relative pressure
- Fixed rain display in inches: values are now shown with 2 decimals; small amounts were previously rounded to 0
- Fixed swapped units of the water leak distance (depth_ch, now mm) and the leak sensor battery (ldsbatt, now V). Existing datapoints are corrected automatically
- water_action (WFC01 gateway) is now read-only: writing was never implemented and had no effect. Existing datapoints are switched to read-only automatically
- Temperature unit changes are now also applied to numbered channels (e.g. temp1 - temp8)
- Listener: ignores invalid forward URLs instead of failing, no longer forwards internal fields, limits request size to 1 MB and shuts down cleanly
- Scheduler: handles responses split over several TCP packets, adds a 10 s connection timeout and no longer queries a gateway when no gateway address is set
- Improved stability: fewer database lookups per update, no more errors for unknown fields, failed gateway requests are logged instead of crashing
- Updated dependencies

## 1.3.0 (2026-11-10)
- #331 Added WH51 raw soil moisture AD values (soilad1 - soilad16)
- #319 Added WH52 / DP110 soil sensor (moisture, temperature, EC, AD values, battery)
- Added WN20 rain gauge battery voltage (wn20batt)
- Fixed channel numbers 10 and higher being mapped to the wrong channel (e.g. soilmoisture12 overwrote channel 2)
- Restored automated npm deploy via trusted publishing
- Updated @iobroker/testing to 6.3.1

## 1.2.12 (2026-11-02)
- #374 Change type if info
- Dependabot updates

## 1.2.11 (2026-09-12)
- #343 Fix humidity mapping
- #339 update role for last_update
- S4036 add .vscode to repo
- S5004 change setInterval
- W1130 default value changed for last_udpate

## 1.2.10 (2026-08-28)
- #341: Fix No unit definition found on target

## 1.2.9 (2026-08-28)
- #338 Added logic to convert temperature units to new proper display units like °C/°F
- #327 Regexp fix for humidity sensors
- #326 Remove .vscode from git
- #326 update adapter-core dependency
- #326 change last_update type to number

## 1.2.8 (2026-08-20)
- Fix #317 last_update type to string (you might need to delete the state manually)

## 1.2.7 (2026-08-20)
- Fix superscript unit and degress for better display (you need to set the temperature unit again in the config screen)

## 1.2.6 (2026-08-20)
- Fix #337 Adapter disabled cased by bootloop - part 2

## 1.2.5 (2026-08-20)
- Fix #337 Adapter disabled cased by bootloop
- Fix #317 last_update type to string (you might need to delete the state manually)
- Fixed some lint warinings

## 1.2.4 (2026-08-17)
- [S5601] translation format changed
- [S5004] Change setInterval()
- [S9508] CHANGELOG_OLD.md removed from package.json
- [#277] Fix unit_config for UVRaw
- [#314] Reject out of bounds values based on min/max
- [W1132] wrong roles fixed
- [S9508] CHANGELOG_OLD.md removed from publishing
- [S5004] Removed plain setInterval()

## 1.2.3 (2026-06-04)
- [W5612] Updated labels
- [E0036] Update release scripts to 5.2.1

## 1.2.2 (2026-06-04)
- (copilot) Adapter requires node.js >= 22 now
- [E0036] Update release scripts to 5.2.0
- [E3022] Update test and release to node 24
- [W0066] Downgrade to node.js 22.x.x to avoid wrong typing is recommended.
- [W1126] common.role updated
- [W5039] Removed admin/words.js
- [W5612] Updated labels
- #292 windheading changed to read only

## 1.2.1 (2026-04-07)
Issue #229: Adding additional parameters for humidity sensors, up to 20 now
Issue #277: Display conversion issue fix (thanks to ManuelBu96)
npm updates
Adapter Checker updates

## 1.2.0 (2026-03-22)
npm dependency updates
automatic dependency updates added

## 1.1.2 (2026-01-19)
npm dependency updates
fix admin page: scheduler reported interval in minutes instead of seconds

## 1.1.1 (2025-12-29)
Changed max values for distance sensore (#262)

## 1.1.0 (2025-12-24)
Added deploy job for release script
Changed to Admin UI to jsonConfig

## 1.0.17 (2025-12-23)
Updates for releasescript changelog logic

## 1.0.16
Typo in io-package.json

## 1.0.15 (2025-12-22)
Translated and adapter checker updates

## 1.0.14
Updates for Repository checker

## 1.0.13
Updates for repositrory checker

## 1.0.0
Support for WFC01 - Smart Water Timer

## 0.11.6
Adapater checker related updates

## 0.11.5
ECOWITT forwarding fixed

## 0.11.4
Fix yearlyrain max value and mapping for CO2 sensors

## 0.10.5
Bugfix for state initialization, removed log messages for forwarding

## 0.10.4
Bugfix for lightning count
new battery states for additional sensors

## 0.10.3
Bugfixes

## 0.10.2
Bugfixes

## 0.10.0
Added new sensors for Lightning, Piezo elements, DP250 and minor fixes

## 0.8.2
Updated UVRaw to maxvalue 4000

## 0.8.1
Bugfix for timestamp and listener

## 0.8.0
Added time stamps for daily min and max values

## 0.7.3
Dependency updates and Travis testing updates

## 0.7.2
Dependency updates for security vulnerabilities

## 0.7.1
Fix Soilbatt mapping

## 0.7.0
Support for Soil Moisture devices like attached to DP1500

## 0.6.6
Adressed github issue #53 - warning on non existing object

## 0.6.5
Removed unneeded events

## 0.6.4
For WH2650: Adding model name and weather station communication frequency datapoint

## 0.6.3
Fixed outdoor humidity

## 0.6.2
Added additional sensor support
