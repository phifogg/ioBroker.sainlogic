# Guide: Fields, Custom fields and Cleanup

This guide explains the tabs **Fields**, **Custom fields** and **Cleanup** in the instance settings of the adapter. Use them to choose which values of the weather station are created as states, to store values the adapter does not know yet, and to remove states that are no longer needed.

[Deutsche Version](../de/README.md)

The screenshots show the admin in German; the English labels are quoted in the text.

- [Basics: where do the fields come from?](#basics)
- [Tab "Fields"](#fields)
- [Tab "Custom fields"](#custom-fields)
- [Tab "Cleanup"](#cleanup)
- [Common tasks](#tasks)
- [Questions and problems](#faq)

<a id="basics"></a>

## Basics: where do the fields come from?

A **field** is a single value delivered by the station, e.g. the outdoor temperature. Every field has a **station key**, the name the station sends it with, and a **source**:

| Source         | How the data arrives                                                                                      | Example station keys                 |
| -------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `wunderground` | Listener: the station calls the adapter regularly and sends the values as URL parameters.                 | `tempf`, `humidity`, `soilmoisture2` |
| `ecowitt`      | Listener: as above, in Ecowitt format.                                                                    | `tempinf`, `soil_ec3`                |
| `scheduler`    | Scheduler: the adapter queries the station via TCP in the configured interval, only the selected queries. | `indoortemp`, `solarradiation`       |
| `gateway`      | The adapter queries the Ecowitt gateway (WFC01 water timer).                                              | `water_temp`, `flow_velocity`        |

The adapter keeps **every field it has ever received** in the state `info.fields`: source, station key, mapped datapoint, target states, last raw value and when the field was first and last received. The list is written at most once per minute, survives restarts and is not cleaned up automatically. In the object browser you can open it with the pencil button of `info.fields`:

![info.fields in the object browser](../img/info-fields.png)

Important:

- **The station is never asked for its fields.** A field only appears once the station has sent it. A new sensor therefore shows up with the next data packet.
- The scheduler only delivers fields of the selected queries. If e.g. "Get Max Values" is off, there are no max fields.
- A scheduler field can have several target states: `indoortemp` from the current values and from the max values is **one** field with the targets `weather.current.indoortemp` and `weather.maxvalues.absolut.indoortemp`.
- Sensors that are registered but not connected are sent with a placeholder (`-9999` or `0xffff`). Such fields are listed in `info.fields` but not written.
- Credentials and protocol parameters of the station (`ID`, `PASSWORD`, `PASSKEY`, `action`, `realtime`, `rtfreq`) are listed in `info.fields` without their value and do not appear in the field table.

<a id="fields"></a>

## Tab "Fields"

![Tab "Fields"](../img/fields-tab.png)

### Field mode

- **Create all known fields** (default): every field the adapter knows is created as a state, as in earlier versions. Single fields can be switched off in the field table.
- **Only fields enabled in the table**: only fields that are in the field table and switched on are written. Everything else is ignored.

### Channel groups

The three switches turn off whole groups at once:

- **Current values (weather.current)**
- **Daily values (weather.daily)**
- **Sensor battery and signal (weather.info)**

A switched off group always wins, even over switched on rows of the field table. Max and min values (`weather.maxvalues`, `weather.minvalues`) only come from the scheduler; switch them in the tab **Scheduler Settings** with the queries "Get Max Values", "Get Min Values" and so on.

### Field table

The table has one row per source and station key:

| Column        | Meaning                                                          |
| ------------- | ---------------------------------------------------------------- |
| Active        | Switch: is the field written?                                    |
| Source        | `wunderground`, `ecowitt`, `scheduler` or `gateway`              |
| Station key   | Name the station sends the field with                            |
| Datapoint     | Field of the adapter the key is mapped to (empty: unknown field) |
| Target states | States the field is written to                                   |

Only the switch "Active" can be changed. Rows are added only with the button **Load received fields**:

1. The instance must be running and must have received data from the station.
2. Click **Load received fields**. The adapter adds all fields of `info.fields` to the table. The station is not queried.
    - Existing rows keep their switch.
    - New fields are added switched on in the field mode "Create all known fields" and switched off in "Only fields enabled in the table".
3. Switch the fields on or off and **save**. The instance restarts and uses the new settings.

Switching a field off only stops its updates. The existing state keeps its last value until you delete it in the tab "Cleanup".

Fields without a mapped datapoint (column "Datapoint" empty) are not known to the adapter yet. Their switch has no effect, see [A new sensor is not recognized](#new-sensor).

<a id="custom-fields"></a>

## Tab "Custom fields"

If the station sends a field the adapter does not know yet (e.g. from a new sensor), you can map it to a state yourself. Custom fields are always written to the channel `weather.custom`, e.g. `weather.custom.pm25_ch1`, so they never get in the way of a built-in field.

1. Click **Load unknown fields**. The instance must be running. The table lists every field received so far without field definition, with a suggestion. New rows are switched off.
2. Check the **Kind** of each row. The suggestion is derived from the station key (e.g. `…tempf` → temperature, `…rain…` → rain) and the example value:
    - **Temperature (°F)**, **Rain (in)**, **Pressure (inHg)**, **Wind speed (mph)**, **Solar radiation (W/m²)**: the station sends these values in US units. The adapter converts them and shows them in the unit chosen in the tab "Unit Settings", just like built-in fields.
    - **Humidity (%)**: value in percent, no conversion.
    - **Number**: value without conversion. Pick the **Unit** from the list (the same units as the built-in fields) or type it, e.g. `µg/m³` for particulate matter. The field is locked for all other kinds.
    - **Text**: for values that are not numbers, e.g. model names.
3. Switch the wanted rows to **Active** and save. The instance restarts. With the next data packet of the station the adapter creates the states.

    ![Tab "Custom fields" with two active fields](../img/custom-fields-tab.png)

Good to know:

- Custom fields are available for the listener only (Wunderground and Ecowitt). Scheduler and gateway send fixed data structures.
- The **Example value** was received when the table was loaded. The current value is in the state or in `info.fields`.
- If the station reports `-9999` (sensor not connected) or text for a number kind, the value is skipped.
- If you change the kind later, the adapter adjusts the state (type and unit) with the next value. Recorded history is not converted.
- If a later version of the adapter knows the field, it writes it to the normal state. The row disappears with the next **Load unknown fields**, and the old state in `weather.custom` shows up in the tab "Cleanup".
- The link **Report a field so that it is built into the adapter** opens a prepared form on GitHub.

<a id="cleanup"></a>

## Tab "Cleanup"

The tab finds states the adapter no longer writes and deletes them after confirmation.

1. Enter in **Days without update** for how long a state must not have received a new value (default 30). This applies to every reason: recently updated states are never listed, not even as "Switched off". States you have just switched off therefore only show up after this number of days; enter e.g. 1 and search on the next day.
2. Click **Find obsolete states**. The instance must be running. The table lists all candidates with a reason:
    - **Switched off**: the channel group or the field is switched off in the tab "Fields", or it is a max/min value whose scheduler query (or the whole scheduler) is off.
    - **Not updated**: no new value for more than the given number of days.
    - **Never updated**: the state has no value at all.
    - **No field definition**: the state belongs to a field the adapter does not know any more.

    ![Tab "Cleanup" with search result](../img/cleanup-tab.png)

3. Check the list. The column **Used by** shows other adapters with settings for the state, e.g. `sql.0` or `history.0` for history. Such states are **not** preselected.
4. Set or clear the checkboxes in the column **Delete**, or all at once with **Select all** / **Deselect all** (this applies to the whole list, including rows hidden by a table filter). Tip: save the list as CSV first with the export button of the table.
5. Click **Delete selected states** and confirm the warning.

    ![Confirmation before deleting](../img/cleanup-confirm.png)

What happens:

- The adapter searches **again** before deleting. Only states that are selected **and** still obsolete are deleted. A state that receives values again in the meantime is kept.
- The adapter's own states (`info.fields`, `info.last_update`, `info.last_listener_update`, `info.softwaretype`) and the channels are never listed.
- Deleting a state removes its value and its settings, e.g. the history setting. **Recorded history data, scripts and visualizations stay bound to the old ID** and no longer find the state.
- If the station sends the field again later, the adapter creates the state again (without the old settings).

The search uses the **saved** settings of the running instance. If you change something in the tab "Fields", save first and search afterwards.

<a id="tasks"></a>

## Common tasks

### Create only selected values

1. Tab "Fields": **Load received fields**.
2. Set the field mode to **Only fields enabled in the table**.
3. Switch on only the wanted fields in the table, save.
4. Tab "Cleanup": **Find obsolete states**. The states you no longer want are listed as "Switched off" once they have not received a value for more than the given number of days (e.g. 1 day), and can be deleted then.

Note: in the mode "Only fields enabled in the table", scheduler fields like the firmware version (`softwaretype`) need a switched on row, too.

### Switch off single values

Keep the field mode **Create all known fields**. **Load received fields**, switch off the unwanted fields, save. Optionally delete them in the tab "Cleanup" afterwards.

Note: `weather.current.windheading` (compass direction) is calculated from `winddir`. Switching off `winddir` also stops the compass direction.

### Do not create battery and signal values

In the tab "Fields", switch off the channel group **Sensor battery and signal (weather.info)** and save.

### Get rid of old sensors and states

Tab "Cleanup": **Find obsolete states**, check the list, **Delete selected states**. States with history are not preselected; select them only if you no longer need the history.

<a id="new-sensor"></a>

### A new sensor is not recognized

1. Check that the station sends the values at all: `info.fields` must contain an entry with the station key. On first reception the log shows "New unmapped field received from …" once.
2. If the entry has `"datafield": null`, the adapter does not know the field yet. You can map it to a state yourself right away in the [tab "Custom fields"](#custom-fields). To get it built in, please report it with the [form on GitHub](https://github.com/phifogg/ioBroker.sainlogic/issues/new?template=new_field.yml) and attach the entry from `info.fields`.
3. If the field is missing in `info.fields`, the station does not send it. Check the sensor in the app of the station. In listener mode the Ecowitt protocol often delivers more fields than Wunderground.

### After changing the protocol or the station

`info.fields` keeps the fields of the old source, and the field table keeps its rows. This does no harm: rows of a source that no longer sends anything have no effect. Old states that are no longer updated show up in the tab "Cleanup" after the configured number of days.

<a id="faq"></a>

## Questions and problems

**A field is missing in the field table.**
The table only contains fields that have been received. Wait for the next data packet of the station (or the next scheduler interval) and click **Load received fields** again.

**The button reports an error.**
The buttons in all three tabs need a running instance. Start the instance and try again.

**"Load unknown fields" shows an empty table.**
The station has only sent fields the adapter knows so far, so there is nothing to map.

**I switched a field off, but the state is still there.**
That is intended: switching off only stops the updates. Delete the state in the tab "Cleanup".

**After an update the admin still shows old or English labels.**
The admin keeps translations it has already loaded until the page is reloaded. Reload the admin page in the browser (F5 or Ctrl+Shift+R).
