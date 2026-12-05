'use strict';

const FIELD_MODE_ALL = 'all';
const FIELD_MODE_TABLE = 'table';

// channel prefix of a target state → config switch of its group; max/min channels are switched by the scheduler
// commands (ws_getmax, ws_getmin, ...) and the info channel is always written
const CHANNEL_GROUPS = [
    { prefix: 'weather.current.', config: 'fields_current' },
    { prefix: 'weather.daily.', config: 'fields_daily' },
    { prefix: 'weather.info.', config: 'fields_sensorinfo' },
];

/**
 * @typedef {object} FieldTableRow
 * @property {boolean} enabled whether the field is written to its states
 * @property {string} source wunderground | ecowitt | scheduler | gateway
 * @property {string} key raw key as sent by the station
 * @property {string} [datafield] mapped datapoint (informational)
 * @property {string} [targets] target states, comma separated (informational)
 * @property {string} [sample] last received value (informational)
 * @property {string} [lastSeen] last reception (informational)
 */

/**
 * @param {string} source data source
 * @param {string} key raw key
 * @returns {string} lookup key
 */
function rowKey(source, key) {
    return `${source}\u0000${key}`;
}

/**
 * Decides from the adapter config which received fields are written to states.
 *
 * Precedence: a switched off channel group always wins, then the table row of the field,
 * then the mode (`all`: fields without row are written, `table`: only enabled rows are written).
 */
class FieldFilter {
    /**
     * @param {Record<string, unknown>} config adapter config (native)
     */
    constructor(config) {
        this.mode = config.field_mode === FIELD_MODE_TABLE ? FIELD_MODE_TABLE : FIELD_MODE_ALL;
        // switches missing in configs of earlier versions mean "on"
        this.disabledPrefixes = CHANNEL_GROUPS.filter(group => config[group.config] === false).map(
            group => group.prefix,
        );
        /** @type {Map<string, boolean>} */
        this.rows = new Map();
        for (const row of Array.isArray(config.field_table) ? config.field_table : []) {
            if (typeof row?.source !== 'string' || typeof row?.key !== 'string' || !row.key) {
                continue;
            }
            const id = rowKey(row.source, row.key);
            // first row wins if a field was entered twice
            if (!this.rows.has(id)) {
                this.rows.set(id, row.enabled !== false);
            }
        }
    }

    /**
     * @returns {number} number of enabled table rows
     */
    get enabledRows() {
        return [...this.rows.values()].filter(Boolean).length;
    }

    /**
     * @param {string} source data source
     * @param {string} key raw key
     * @param {string} target target state ID (relative to the adapter namespace)
     * @returns {boolean} whether the value is written
     */
    isEnabled(source, key, target) {
        if (this.disabledPrefixes.some(prefix => `${target}.`.startsWith(prefix))) {
            return false;
        }
        const row = this.rows.get(rowKey(source, key));
        if (row != null) {
            return row;
        }
        return this.mode === FIELD_MODE_ALL;
    }
}

/**
 * @param {number} ms timestamp
 * @returns {string} local time of the adapter host, e.g. `2026-12-05 21:45`
 */
function formatTimestamp(ms) {
    const d = new Date(ms);
    const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Merges the fields received so far into the mapping table, keeping the switches of existing rows.
 *
 * @param {FieldTableRow[] | undefined} table current table (possibly not saved yet)
 * @param {import('./fieldregistry').FieldRegistryEntry[]} fields entries of the field registry
 * @param {string} mode field mode: new fields are enabled in mode `all` and disabled in mode `table`
 * @returns {FieldTableRow[]} merged table, sorted by source and key
 */
function mergeFieldTable(table, fields, mode) {
    /** @type {Map<string, FieldTableRow>} */
    const rows = new Map();
    for (const row of Array.isArray(table) ? table : []) {
        if (typeof row?.source === 'string' && typeof row?.key === 'string' && row.key) {
            const id = rowKey(row.source, row.key);
            if (!rows.has(id)) {
                rows.set(id, { ...row, enabled: row.enabled !== false });
            }
        }
    }

    for (const field of fields) {
        if (field.protocolKey) {
            // protocol parameters (PASSWORD, rtfreq, ...) are never written to states, a switch would have no effect
            continue;
        }
        const id = rowKey(field.source, field.key);
        const existing = rows.get(id);
        rows.set(id, {
            enabled: existing ? existing.enabled : mode !== FIELD_MODE_TABLE,
            source: field.source,
            key: field.key,
            datafield: field.datafield ?? '',
            targets: field.targets.join(', '),
            sample: field.sample == null ? '' : String(field.sample),
            lastSeen: field.lastSeen ? formatTimestamp(field.lastSeen) : '',
        });
    }

    return [...rows.values()].sort(
        (a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key, 'en', { numeric: true }),
    );
}

module.exports = { FieldFilter, mergeFieldTable, FIELD_MODE_ALL, FIELD_MODE_TABLE, CHANNEL_GROUPS };
