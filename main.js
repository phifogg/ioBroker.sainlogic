/* jshint node: true */
'use strict';

/*
 * Created with @iobroker/create-adapter v1.24.1
 */

// The adapter-core module gives you access to the core ioBroker functions
// you need to create an adapter
const utils = require('@iobroker/adapter-core');

// Load your modules here, e.g.:
const Listener = require('./lib/listener');
const Scheduler = require('./lib/scheduler');
const FieldRegistry = require('./lib/fieldregistry');
const { FieldFilter, FIELD_MODE_TABLE } = require('./lib/fieldfilter');
const { CustomFields } = require('./lib/customfields');
const { findObsoleteStates, normalizeCleanupDays, setSelection } = require('./lib/cleanup');
const { discover } = require('./lib/discovery');
const { Watchdog } = require('./lib/watchdog');
const { isRaining, RAINING_ID } = require('./lib/raining');
const { updateInfoStates } = require('./lib/infostates');
const { instanceObjects } = require('./io-package.json');

// states created from io-package.json belong to the adapter itself and are never offered for deletion
const PROTECTED_STATE_IDS = new Set(instanceObjects.filter(obj => obj.type === 'state').map(obj => obj._id));
const { DATAFIELDS } = require('./lib/constants');

class Sainlogic extends utils.Adapter {
    /**
     * @param  [options] Adapter options
     */
    constructor(options) {
        super({
            ...options,
            name: 'sainlogic',
        });
        this.knownDatapoints = new Set();
        this.fieldRegistry = new FieldRegistry(this);
        this.on('ready', this.onReady.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    /**
     * Checks and updates the unit of an existing datapoint if the configured display unit changed.
     *
     * @param {object} attrdef Attribute definition from DATAFIELDS
     * @param {ioBroker.Object} obj Existing ioBroker object
     * @param {boolean} [convertExistingState] Whether to convert and re-write the currently stored state value
     */
    async checkUnit(attrdef, obj, convertExistingState = true) {
        const c_id = obj._id;
        const target_unit = this.config[attrdef.unit_config];
        const target_unit_definition = attrdef.units.find(function (unit) {
            return unit.display_name == target_unit || unit.value == target_unit;
        });
        const target_display_unit = target_unit_definition?.display_name || target_unit;

        if (target_display_unit != obj.common.unit) {
            // change and convert unit
            this.log.info(
                `Unit changed for ${c_id} from ${obj.common.unit} to ${target_display_unit}, updating data point`,
            );
            await this.extendObjectAsync(c_id, {
                common: {
                    type: attrdef.type,
                    role: attrdef.role,
                    unit: target_display_unit,
                    // limits have to follow the unit, otherwise converted values exceed them (e.g. 95 °F > max 80)
                    ...this.getDisplayLimits(attrdef),
                },
                native: {},
            });

            if (convertExistingState) {
                const my_source_unit = attrdef.units.filter(function (unit) {
                    return unit.display_name == obj.common.unit || unit.value == obj.common.unit;
                });

                const conversion_rule_back = my_source_unit[0]?.main_unit_conversion;
                const st = await this.getStateAsync(c_id);

                if (st) {
                    let new_value = st.val;

                    // convert back if required
                    if (conversion_rule_back != null && new_value != null) {
                        new_value = conversion_rule_back(new_value);
                    }

                    new_value = this.toDisplayUnit(attrdef, new_value);
                    await this.setStateAsync(c_id, { val: new_value, ack: true });
                }
            }
        }
    }

    /**
     * Converts the given value to the target unit for given attribute definition
     *
     * @param attrdef Attribute definition
     * @param value Value to convert
     * @returns converted value
     */
    toDisplayUnit(attrdef, value) {
        const target_unit = this.config[attrdef.unit_config];
        const my_target_unit = attrdef.units.filter(function (unit) {
            return unit.display_name == target_unit || unit.value == target_unit;
        });

        if (!my_target_unit.length) {
            this.log.warn(
                `No unit definition found for ${attrdef.id} and target unit '${target_unit}', using raw value`,
            );
            return value;
        }

        const conversion_rule_forward = my_target_unit[0].display_conversion;
        this.log.debug(
            `Target for ${attrdef.id} unit is set: ${target_unit}${conversion_rule_forward ? ' (converted)' : ''}`,
        );

        let new_value = value;

        // convert forward if required
        if (conversion_rule_forward != null) {
            new_value = conversion_rule_forward(value);
        }

        return new_value;
    }

    /**
     * Returns the configured display unit of an attribute (or its fixed unit).
     *
     * @param {object} attrdef Attribute definition
     * @returns {string} display unit
     */
    getDisplayUnit(attrdef) {
        if (attrdef.unit_config == null) {
            return attrdef.unit ?? '';
        }
        const target_unit = this.config[attrdef.unit_config];
        const definition = attrdef.units?.find(unit => unit.display_name == target_unit || unit.value == target_unit);
        return definition?.display_name || target_unit || attrdef.unit || '';
    }

    /**
     * Returns min/max of an attribute converted from its main unit to the configured display unit.
     *
     * @param {object} attrdef Attribute definition
     * @returns {{ min?: number, max?: number }} limits in display unit
     */
    getDisplayLimits(attrdef) {
        /** @type {{ min?: number, max?: number }} */
        const limits = {};
        for (const key of /** @type {const} */ (['min', 'max'])) {
            const limit = attrdef[key];
            if (limit == null) {
                continue;
            }
            // all unit conversions are increasing linear functions, so min stays min and max stays max
            limits[key] = attrdef.unit_config ? Number(this.toDisplayUnit(attrdef, limit)) : limit;
        }
        return limits;
    }

    async migrateTemperatureUnit() {
        const migratedUnit = {
            C: '°C',
            F: '°F',
        }[this.config.unit_temperature];

        if (!migratedUnit) {
            return;
        }

        const previousUnit = this.config.unit_temperature;
        this.config.unit_temperature = migratedUnit;
        try {
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: {
                    unit_temperature: migratedUnit,
                },
            });
            this.log.info(`Migrated temperature unit configuration from ${previousUnit} to ${migratedUnit}`);
        } catch (error) {
            this.log.error(`Could not persist temperature unit migration: ${error}`);
        }
    }

    async migrateTemperatureDatapoints() {
        const temperatureFields = new Map(
            DATAFIELDS.filter(attrdef => attrdef.unit_config === 'unit_temperature').map(attrdef => [
                attrdef.id,
                attrdef,
            ]),
        );

        // scan all existing objects once, so indexed channels (e.g. weather.current.1.temp) are covered too
        const objects = await this.getAdapterObjectsAsync();
        for (const obj of Object.values(objects)) {
            if (obj.type !== 'state') {
                continue;
            }
            const attrdef = temperatureFields.get(obj._id.split('.').pop() ?? '');
            if (attrdef) {
                await this.checkUnit(attrdef, obj, true);
            }
        }
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    async onReady() {
        // Initialize your adapter here

        // The adapters config (in the instance object everything under the attribute "native") is accessible via
        // this.config:

        await this.migrateTemperatureUnit();
        await this.migrateTemperatureDatapoints();
        await updateInfoStates(this, instanceObjects);
        await this.fieldRegistry.load();
        this.fieldFilter = new FieldFilter(this.config);
        this.customFields = new CustomFields(this.config.custom_fields);
        if (this.customFields.size) {
            this.log.info(`${this.customFields.size} custom fields active`);
        }
        if (this.fieldFilter.mode === FIELD_MODE_TABLE) {
            this.log.info(`Field mode "table": writing ${this.fieldFilter.enabledRows} enabled fields only`);
            if (!this.fieldFilter.enabledRows) {
                this.log.warn('Field mode "table" is active, but no field is enabled in the field table');
            }
        }

        this.watchdog = new Watchdog(this.config, this);
        this.watchdog.start();

        if (this.config.scheduler_active == true) {
            this.log.info('Starting Scheduler');
            this.scheduler = new Scheduler(this.config, this);
            this.scheduler.start();
        }

        if (this.config.listener_active == true) {
            this.listener = new Listener(
                this.config.listener_ip,
                this.config.listener_port,
                this.config.path,
                this.config.listener_protocol,
                this.config.listener_forward_url,
                this,
            );
            this.listener.start();
        }
    }

    /**
     * Ensures the datapoint exists with up-to-date unit metadata and writes its state value.
     *
     * @param {string} obj_id Target state object ID
     * @param {object} _that Adapter reference (kept for backwards compatibility)
     * @param {object} attrdef Attribute definition from DATAFIELDS
     * @param {string} attrname Human-readable attribute name
     * @param {string | number | boolean} value Value to write
     */
    async verify_datapoint(obj_id, _that, attrdef, attrname, value) {
        // check target type and type-cast if needed
        /** @type {string | number | boolean} */
        let default_value = attrdef.type == 'boolean' ? false : '';
        const limits = attrdef.type == 'number' ? this.getDisplayLimits(attrdef) : {};
        if (attrdef.type == 'number') {
            if (value != null) {
                default_value = 0;
                value = parseFloat(String(value));
            } else {
                value = 0;
                default_value = 0;
            }

            if (!Number.isFinite(value)) {
                this.log.warn(`Rejected invalid numeric value for "${obj_id}": ${value} is not a finite number`);
                return;
            }

            // value is already converted to the display unit, so compare against converted limits
            if (limits.min != null && value < limits.min) {
                this.log.warn(`Rejected out-of-range value for "${obj_id}": ${value} less than min ${limits.min}`);
                return;
            }

            if (limits.max != null && value > limits.max) {
                this.log.warn(`Rejected out-of-range value for "${obj_id}": ${value} greater than max ${limits.max}`);
                return;
            }
        } else if (attrdef.type == 'string') {
            value = `${value}`;
        }

        if (!this.knownDatapoints.has(obj_id)) {
            const obj = await this.getObjectAsync(obj_id);
            if (!obj) {
                const desc = attrdef.channels?.find(c => `${c.channel}.${attrdef.id}` === obj_id)?.desc;
                this.log.info(`Creating new data point: ${obj_id}`);
                await this.setObjectNotExistsAsync(obj_id, {
                    type: 'state',
                    common: {
                        name: attrname,
                        ...(desc ? { desc } : {}),
                        type: attrdef.type,
                        unit: this.getDisplayUnit(attrdef),
                        role: attrdef.role,
                        min: limits.min,
                        max: limits.max,
                        states: attrdef.states,
                        def: default_value,
                        read: true,
                        write: attrdef.writeable ? true : false,
                        mobile: {
                            admin: {
                                visible: true,
                            },
                        },
                    },
                    native: {},
                });
            } else {
                // align metadata of objects created by earlier versions
                const commonUpdate = {};
                const writeable = !!attrdef.writeable;
                if (obj.common?.type && obj.common.type !== attrdef.type) {
                    // e.g. the kind of a custom field was changed from number to text
                    commonUpdate.type = attrdef.type;
                }
                if (!!obj.common?.write !== writeable) {
                    // e.g. water_action was writable in earlier versions
                    commonUpdate.write = writeable;
                }
                if (attrdef.unit_config == null && (obj.common?.unit ?? '') !== (attrdef.unit ?? '')) {
                    // fixed units without a configurable display unit, e.g. depth_ch (mm) / ldsbatt (V)
                    commonUpdate.unit = attrdef.unit ?? '';
                }
                /** @type {('min' | 'max')[]} */
                const staleNullLimits = [];
                for (const key of /** @type {const} */ (['min', 'max'])) {
                    // limits in display unit, e.g. after tightening limits or for °F / inch users
                    if (limits[key] != null && obj.common?.[key] !== limits[key]) {
                        commonUpdate[key] = limits[key];
                    } else if (limits[key] == null && obj.common && key in obj.common && obj.common[key] == null) {
                        // 1.3.0 stored "max": null (e.g. soilad), which js-controller treats as 0 (#395)
                        staleNullLimits.push(key);
                    }
                }
                if (staleNullLimits.length) {
                    // extendObject cannot remove keys, so rewrite the whole object
                    this.log.info(`Removing empty ${staleNullLimits.join('/')} limits of ${obj_id}`);
                    const common = { ...obj.common, ...commonUpdate };
                    for (const key of staleNullLimits) {
                        delete common[key];
                    }
                    await this.setObjectAsync(obj_id, /** @type {ioBroker.StateObject} */ ({ ...obj, common }));
                } else if (Object.keys(commonUpdate).length) {
                    this.log.info(`Updating metadata of ${obj_id}: ${JSON.stringify(commonUpdate)}`);
                    await this.extendObjectAsync(obj_id, { common: commonUpdate });
                }
                if (attrdef.unit_config != null) {
                    await this.checkUnit(attrdef, obj, false);
                }
            }

            this.knownDatapoints.add(obj_id);
        }

        await this.setStateAsync(obj_id, { val: value, ack: true });
    }

    /**
     * @param {Date} date Date of the update
     * @param obj_values JSON response with values
     */
    setStates(date, obj_values) {
        this.setStateAsync('info.last_update', { val: date.toString(), ack: true });

        for (const attr in obj_values) {
            // extract attribute id w/o channel
            const c_id = attr.split('.').pop();

            // check if this has a mapping to the current protocol
            this.log.debug(`Setting value from data for ${attr} to ${obj_values[attr]}`);
            // custom fields first: their last ID segment may equal a built-in field (weather.custom.co2)
            const customDef = this.customFields?.byTarget.get(attr);
            const my_attr_def = customDef ?? DATAFIELDS.find(def => def.id == c_id);
            if (!my_attr_def) {
                this.log.warn(`No datafield definition found for "${attr}" (${c_id}), skipping`);
                continue;
            }

            let display_val = obj_values[attr];
            if (my_attr_def.unit_config) {
                display_val = this.toDisplayUnit(my_attr_def, display_val);
            }

            const attrName = my_attr_def.channels?.[0]?.name || my_attr_def.id;
            this.verify_datapoint(attr, this, my_attr_def, attrName, display_val).catch(err => {
                this.log.error(`Error updating datapoint ${attr}: ${err}`);
            });

            if (c_id == 'winddir' && !customDef) {
                const winddir_attrdef = DATAFIELDS.find(def => def.id == 'windheading');
                if (winddir_attrdef) {
                    const winddirName = winddir_attrdef.channels?.[0]?.name || winddir_attrdef.id;
                    this.verify_datapoint(
                        'weather.current.windheading',
                        this,
                        winddir_attrdef,
                        winddirName,
                        this.getHeading(display_val, 16),
                    ).catch(err => {
                        this.log.error(`Error updating windheading: ${err}`);
                    });
                }
            }
        }

        const raining = isRaining(obj_values, this.config.rain_threshold);
        const rainingDef = DATAFIELDS.find(def => def.id == 'raining');
        if (raining != null && rainingDef) {
            const rainingName = rainingDef.channels?.[0]?.name || rainingDef.id;
            this.verify_datapoint(RAINING_ID, this, rainingDef, rainingName, raining).catch(err => {
                this.log.error(`Error updating ${RAINING_ID}: ${err}`);
            });
        }
    }

    /**
     * Handles sendTo messages, e.g. from the admin UI.
     *
     * @param {ioBroker.Message} obj Message object
     */
    async onMessage(obj) {
        if (typeof obj !== 'object' || !obj.command) {
            return;
        }

        /** @type {object} */
        let response;
        try {
            response = await this.handleMessage(obj);
        } catch (error) {
            this.log.error(`Error handling message ${obj.command}: ${error}`);
            response = { error: String(error) };
        }

        if (obj.callback) {
            this.sendTo(obj.from, obj.command, response, obj.callback);
        }
    }

    /**
     * @param {ioBroker.Message} obj Message object
     * @returns {Promise<object>} response
     */
    async handleMessage(obj) {
        const data = obj.message && typeof obj.message === 'object' ? obj.message : {};
        /** @type {object} */
        let response;
        switch (obj.command) {
            case 'getFields':
                // every raw key received so far, with mapping, target states and last value
                response = { fields: this.fieldRegistry.list() };
                break;
            case 'findObsoleteStates':
                // "Find obsolete states" button
                response = { native: { cleanup_list: await this.findObsoleteStates(data.days) } };
                break;
            case 'selectObsoleteStates':
                // "Select all" / "Deselect all" buttons: the admin sends the current list
                response = { native: { cleanup_list: setSelection(data.list, data.select === true) } };
                break;
            case 'deleteObsoleteStates': {
                // "Delete selected states" button: the admin sends the current list with the selection
                const list = Array.isArray(data.list) ? data.list : [];
                response = { native: { cleanup_list: await this.deleteObsoleteStates(list, data.days) } };
                break;
            }
            case 'discoverStations':
                // "Search weather station" in the tab 'Scheduler' (src-admin/src/StationSearch.tsx)
                response = await this.discoverStations(data);
                break;
            default:
                this.log.warn(`Unknown message command: ${obj.command}`);
                response = { error: `Unknown command: ${obj.command}` };
        }
        return response;
    }

    /**
     * Searches weather stations by broadcast and subnet scan, for the dialog of the scheduler tab.
     *
     * @param {{ subnet?: unknown, port?: unknown }} data subnet to scan and TCP port
     * @returns {Promise<object>} stations found, or an error
     */
    async discoverStations(data) {
        const stations = await discover({
            subnet: typeof data.subnet === 'string' ? data.subnet : '',
            port: Number(data.port),
            log: msg => this.log.debug(msg),
        });
        this.log.info(
            `Discovery found ${stations.length} weather station(s)${stations.length ? `: ${stations.map(s => s.ip).join(', ')}` : ''}`,
        );
        if (!stations.length) {
            // the dialog shows its own text for it
            return { error: 'noStationFound' };
        }
        return {
            stations: stations.map(s => ({
                ip: s.ip,
                port: s.port,
                firmware: s.firmware ?? '',
                mac: s.mac ?? '',
                name: s.name ?? '',
                method: s.method,
            })),
        };
    }

    /**
     * Lists states that are switched off, outdated or no longer defined (based on the running configuration).
     *
     * @param {unknown} days states not updated for more days are outdated
     * @returns {Promise<import('./lib/cleanup').CleanupRow[]>} obsolete states
     */
    async findObsoleteStates(days) {
        const objects = await this.getAdapterObjectsAsync();
        const states = await this.getStatesAsync('*');
        const rows = findObsoleteStates({
            namespace: this.namespace,
            objects,
            states,
            protectedIds: PROTECTED_STATE_IDS,
            config: this.config,
            filter: this.fieldFilter ?? new FieldFilter(this.config),
            fields: this.fieldRegistry.list(),
            days: Number(days),
        });
        const counts = rows.reduce((acc, row) => ({ ...acc, [row.reason]: (acc[row.reason] ?? 0) + 1 }), {});
        this.log.info(
            `Obsolete states (not updated for more than ${normalizeCleanupDays(days)} days): ${rows.length} ${JSON.stringify(counts)}`,
        );
        return rows;
    }

    /**
     * Deletes the selected states of the list, but only those that are still obsolete.
     *
     * @param {Partial<import('./lib/cleanup').CleanupRow>[]} list list shown in the admin, with selection
     * @param {unknown} days threshold the list was created with
     * @returns {Promise<import('./lib/cleanup').CleanupRow[]>} list after deletion
     */
    async deleteObsoleteStates(list, days) {
        const selected = new Set(list.filter(row => row?.delete === true).map(row => row.id));
        // search again: a state may have been updated or switched on since the list was created
        const current = await this.findObsoleteStates(days);
        const toDelete = current.filter(row => selected.has(row.id));

        const deleted = new Set();
        for (const row of toDelete) {
            try {
                await this.delObjectAsync(row.id);
                this.knownDatapoints.delete(row.id);
                deleted.add(row.id);
            } catch (error) {
                this.log.error(`Could not delete ${row.id}: ${error}`);
            }
        }
        if (deleted.size) {
            this.log.info(`Deleted ${deleted.size} obsolete states: ${[...deleted].join(', ')}`);
        }
        const skipped = [...selected].filter(id => !current.some(row => row.id === id));
        if (skipped.length) {
            this.log.info(`Kept ${skipped.length} selected states that are no longer obsolete: ${skipped.join(', ')}`);
        }

        // keep the selection of the remaining rows
        return current.filter(row => !deleted.has(row.id)).map(row => ({ ...row, delete: selected.has(row.id) }));
    }

    // taken from https://www.programmieraufgaben.ch/aufgabe/windrichtung-bestimmen/ibbn2e7d
    getHeading(degrees, precision) {
        this.log.debug(`Determining wind heading for ${degrees} and precision ${precision}`);
        precision = precision || 16;
        let directions = [],
            direction = 0;
        const step = 360 / precision;
        let i = step / 2;

        switch (precision) {
            case 4:
                directions = 'N O S W'.split(' ');
                break;
            case 8:
                directions = 'N NO O SO S SW W NW'.split(' ');
                break;
            case 16:
                directions = ('N NNO NO ONO O OSO SO ' + 'SSO S SSW SW WSW W WNW NW NNW').split(' ');
                break;
            case 32:
                directions = (
                    'N NzO NNO NOzN NO NOzO ONO OzN O OzS OSO ' +
                    'SOzO SO SOzS SSO SzO S SzW SSW SWzS SW SWzW WSW WzS W WzN ' +
                    'WNW NWzW NW NWzN NNW NzW'
                ).split(' ');
                break;
            default:
                this.log.error('Wind heading could not be determined: invalid precision');
                return '';
        }

        if (degrees < 0 || degrees > 360) {
            this.log.error('Wind heading could not be determined: wind direction outside boundary');
            return '';
        }
        if (degrees <= i || degrees >= 360 - i) {
            return 'N';
        }
        while (i <= degrees) {
            direction++;
            i += step;
        }

        this.log.debug(`GetHeading returning: ${directions[direction]}`);
        return directions[direction];
    }
    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     *
     * @param {() => void} callback Callback function
     */
    async onUnload(callback) {
        try {
            if (this.scheduler) {
                this.scheduler.stop();
            }
            if (this.listener) {
                await this.listener.stop();
            }
            await this.watchdog?.stop();
            // persist keys received since the last debounced write
            await this.fieldRegistry.save();
            this.log.info('Sainlogic Adapter gracefully shut down...');
            callback();
        } catch (e) {
            this.log.error(`Error during shutdown of Sainlogic Adapter: ${e}`);
            callback();
        }
    }
}

// @ts-expect-error parent is a valid property on module
if (module.parent) {
    // Export the constructor in compact mode
    /**
     * @param {Partial<ioBroker.AdapterOptions>} [options] Adapter options
     */
    module.exports = options => new Sainlogic(options);
} else {
    // otherwise start the instance directly
    new Sainlogic();
}
