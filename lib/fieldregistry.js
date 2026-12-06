'use strict';

const { suggestCustomField } = require('./customfields');

const REGISTRY_STATE = 'info.fields';
const SAVE_DELAY_MS = 60 * 1000;
// credentials sent by the station (WU station ID / password, Ecowitt passkey): keep the key, never the value
const SECRET_KEYS = /^(ID|PASSWORD|PASSKEY)$/i;
const REDACTED = '***';

/**
 * @typedef {object} FieldRegistryEntry
 * @property {string} source Data source: wunderground | ecowitt | scheduler | gateway
 * @property {string} key Raw key as sent by the station, e.g. `soilmoisture12` / `tempf` or the binary field name
 * @property {string | null} datafield Mapped DATAFIELDS id, `null` if the key is unmapped
 * @property {string[]} targets State IDs (relative to the adapter namespace) the key was written to
 * @property {string | number | boolean | null} sample Last received value, `null` if the station reported "no value"
 * @property {number} firstSeen Timestamp (ms) of the first reception
 * @property {number} lastSeen Timestamp (ms) of the last reception
 * @property {boolean} [protocolKey] upload protocol parameter (e.g. `PASSWORD`, `rtfreq`), not a sensor value
 * @property {import('./customfields').CustomFieldSuggestion} [suggestion] how an unmapped key could be stored
 */

/**
 * Records every key received from the station, persisted in the json state `info.fields`.
 * Writes are debounced, so frequent listener updates do not hit the database on every packet.
 */
class FieldRegistry {
    /**
     * @param {object} adapter adapter instance (log, getStateAsync, setStateAsync, setTimeout, clearTimeout)
     * @param {number} [saveDelayMs] delay between a change and writing the state
     */
    constructor(adapter, saveDelayMs = SAVE_DELAY_MS) {
        this.adapter = adapter;
        this.saveDelayMs = saveDelayMs;
        /** @type {Map<string, FieldRegistryEntry>} */
        this.entries = new Map();
        this.dirty = false;
        this.saveTimer = null;
    }

    /**
     * Restores the registry from `info.fields`; a missing or broken state starts an empty registry.
     */
    async load() {
        let state;
        try {
            state = await this.adapter.getStateAsync(REGISTRY_STATE);
        } catch (error) {
            this.adapter.log.warn(`Could not read ${REGISTRY_STATE}: ${error}`);
            return;
        }
        if (!state?.val) {
            return;
        }

        let list;
        try {
            list = JSON.parse(String(state.val));
        } catch (error) {
            this.adapter.log.warn(`Ignoring invalid content of ${REGISTRY_STATE}: ${error}`);
            return;
        }
        if (!Array.isArray(list)) {
            return;
        }

        for (const entry of list) {
            if (typeof entry?.source !== 'string' || typeof entry?.key !== 'string') {
                continue;
            }
            /** @type {FieldRegistryEntry} */
            const restored = {
                source: entry.source,
                key: entry.key,
                datafield: typeof entry.datafield === 'string' ? entry.datafield : null,
                targets: Array.isArray(entry.targets) ? entry.targets.filter(t => typeof t === 'string') : [],
                sample: entry.sample ?? null,
                firstSeen: Number(entry.firstSeen) || 0,
                lastSeen: Number(entry.lastSeen) || 0,
                ...(entry.protocolKey === true ? { protocolKey: true } : {}),
            };
            // computed again, so improved rules of an update apply to stored entries
            FieldRegistry.updateSuggestion(restored);
            this.entries.set(FieldRegistry.entryKey(entry.source, entry.key), restored);
        }
        this.adapter.log.debug(`Field registry loaded with ${this.entries.size} entries`);
    }

    /**
     * Adds a suggestion for unmapped sensor keys and removes it from all other entries.
     *
     * @param {FieldRegistryEntry} entry registry entry, changed in place
     */
    static updateSuggestion(entry) {
        if (!entry.datafield && !entry.protocolKey) {
            entry.suggestion = suggestCustomField(entry.key, entry.sample);
        } else {
            delete entry.suggestion;
        }
    }

    /**
     * @param {string} source data source
     * @param {string} key raw key
     * @returns {string} map key
     */
    static entryKey(source, key) {
        return `${source}\u0000${key}`;
    }

    /**
     * Records the reception of a raw key.
     *
     * @param {string} source data source: wunderground | ecowitt | scheduler | gateway
     * @param {string} key raw key as sent by the station
     * @param {object} [info] mapping details
     * @param {string | null} [info.datafield] mapped DATAFIELDS id, `null`/missing if unmapped
     * @param {string | null} [info.target] state ID the value is written to
     * @param {unknown} [info.sample] received value, `null` if the station reported "no value"
     * @param {boolean} [info.protocolKey] upload protocol parameter, not a sensor value: not reported as unmapped
     * @param {number} [info.now] reception time (ms), for tests
     */
    record(
        source,
        key,
        { datafield = null, target = null, sample = null, protocolKey = false, now = Date.now() } = {},
    ) {
        const id = FieldRegistry.entryKey(source, key);
        const value = SECRET_KEYS.test(key) ? REDACTED : FieldRegistry.normalizeSample(sample);
        const entry = this.entries.get(id);

        if (!entry) {
            /** @type {FieldRegistryEntry} */
            const created = {
                source,
                key,
                datafield: datafield ?? null,
                targets: target ? [target] : [],
                sample: value,
                firstSeen: now,
                lastSeen: now,
                ...(protocolKey ? { protocolKey: true } : {}),
            };
            FieldRegistry.updateSuggestion(created);
            this.entries.set(id, created);
            if (!datafield && !protocolKey) {
                this.adapter.log.info(`New unmapped field received from ${source}: "${key}" = ${value}`);
            }
        } else {
            entry.datafield = datafield ?? null;
            if (target && !entry.targets.includes(target)) {
                entry.targets.push(target);
                entry.targets.sort();
            }
            entry.sample = value;
            entry.lastSeen = now;
            if (protocolKey) {
                entry.protocolKey = true;
            } else {
                delete entry.protocolKey;
            }
            FieldRegistry.updateSuggestion(entry);
        }
        this.scheduleSave();
    }

    /**
     * Keeps samples small and JSON-friendly.
     *
     * @param {unknown} sample received value
     * @returns {string | number | boolean | null} normalized value
     */
    static normalizeSample(sample) {
        if (sample == null) {
            return null;
        }
        if (typeof sample === 'number' || typeof sample === 'boolean') {
            return Number.isNaN(sample) ? null : sample;
        }
        const text = typeof sample === 'string' ? sample : JSON.stringify(sample);
        return text.length > 100 ? `${text.slice(0, 100)}…` : text;
    }

    /**
     * @returns {FieldRegistryEntry[]} all entries, sorted by source and key
     */
    list() {
        return [...this.entries.values()].sort(
            (a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key, 'en', { numeric: true }),
        );
    }

    /**
     * Forgets all recorded keys (e.g. after a station change).
     */
    async clear() {
        this.entries.clear();
        this.dirty = true;
        await this.save();
    }

    /**
     * Marks the registry as changed and writes it after the save delay.
     */
    scheduleSave() {
        this.dirty = true;
        if (this.saveTimer) {
            return;
        }
        this.saveTimer = this.adapter.setTimeout(() => {
            this.saveTimer = null;
            this.save().catch(error => this.adapter.log.error(`Could not write ${REGISTRY_STATE}: ${error}`));
        }, this.saveDelayMs);
    }

    /**
     * Writes the registry to `info.fields` if anything changed since the last write.
     */
    async save() {
        if (this.saveTimer) {
            this.adapter.clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (!this.dirty) {
            return;
        }
        this.dirty = false;
        await this.adapter.setStateAsync(REGISTRY_STATE, { val: JSON.stringify(this.list()), ack: true });
    }
}

module.exports = FieldRegistry;
module.exports.REGISTRY_STATE = REGISTRY_STATE;
