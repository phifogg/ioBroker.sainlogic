'use strict';

const { COMMANDS, DATAFIELDS, PROT_WU, PROT_EW } = require('./constants');
const { CUSTOM_CHANNEL, CustomFields } = require('./customfields');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CLEANUP_DAYS = 30;

const REASON_SWITCHED_OFF = 'switched_off';
const REASON_STALE = 'stale';
const REASON_NEVER_UPDATED = 'never_updated';
const REASON_UNKNOWN = 'unknown';

const KNOWN_FIELD_IDS = new Set(DATAFIELDS.map(def => def.id));

// channels written by the listener; scheduler commands writing other channels (max/min) are their only source
const LISTENER_CHANNELS = new Set(
    DATAFIELDS.filter(def => def[PROT_WU] || def[PROT_EW])
        .map(def => def.channels?.[0]?.channel)
        .filter(Boolean),
);
const SCHEDULER_ONLY_CHANNELS = COMMANDS.filter(
    cmd => cmd.configurable && cmd.channel && cmd.config_variable && !LISTENER_CHANNELS.has(cmd.channel),
).map(cmd => ({ prefix: `${cmd.channel}.`, config: String(cmd.config_variable) }));

/**
 * @typedef {object} CleanupRow
 * @property {boolean} delete whether the state is deleted by "Delete selected states"
 * @property {string} id state ID relative to the adapter namespace
 * @property {string} reason switched_off | stale | never_updated | unknown
 * @property {string} lastUpdate last update (local time of the adapter host), empty if never updated
 * @property {string} usedBy instances with settings for this state (common.custom), e.g. `sql.0`
 */

/**
 * @param {unknown} days number of days from the admin
 * @returns {number} the number, or the default for missing / invalid input
 */
function normalizeCleanupDays(days) {
    return Number(days) > 0 ? Number(days) : DEFAULT_CLEANUP_DAYS;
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
 * Decides whether a state would not be written with the current settings.
 *
 * @param {string} id state ID relative to the adapter namespace
 * @param {object} context settings
 * @param {Record<string, unknown>} context.config adapter config
 * @param {import('./fieldfilter').FieldFilter} context.filter field filter
 * @param {import('./fieldregistry').FieldRegistryEntry[]} context.fields entries of the field registry
 * @returns {boolean} true if the adapter does not write this state any more
 */
function isSwitchedOff(id, { config, filter, fields }) {
    const path = `${id}.`;
    if (filter.disabledPrefixes.some(prefix => path.startsWith(prefix))) {
        return true;
    }
    const schedulerChannel = SCHEDULER_ONLY_CHANNELS.find(channel => path.startsWith(channel.prefix));
    if (schedulerChannel && (!config.scheduler_active || !config[schedulerChannel.config])) {
        return true;
    }
    // all received fields writing this state are switched off in the field table / mode
    const writers = fields.filter(field => field.targets.includes(id));
    return writers.length > 0 && writers.every(field => !filter.isEnabled(field.source, field.key, id));
}

/**
 * Lists states of the adapter that were not updated for the given number of days (or never),
 * with the reason: switched off, no longer defined, never updated or just outdated.
 *
 * @param {object} input current objects, states and settings
 * @param {string} input.namespace adapter namespace, e.g. `sainlogic.0`
 * @param {Record<string, ioBroker.Object>} input.objects objects of the adapter (full IDs)
 * @param {Record<string, ioBroker.State | null | undefined>} input.states states of the adapter (full IDs)
 * @param {Set<string>} input.protectedIds state IDs (relative) that are never offered, e.g. instance objects
 * @param {Record<string, unknown>} input.config adapter config
 * @param {import('./fieldfilter').FieldFilter} input.filter field filter
 * @param {import('./fieldregistry').FieldRegistryEntry[]} input.fields entries of the field registry
 * @param {number} [input.days] only states not updated for more days are listed, whatever the reason
 * @param {number} [input.now] current time (ms), for tests
 * @returns {CleanupRow[]} obsolete states, sorted by ID
 */
function findObsoleteStates({
    namespace,
    objects,
    states,
    protectedIds,
    config,
    filter,
    fields,
    days = DEFAULT_CLEANUP_DAYS,
    now = Date.now(),
}) {
    const maxAge = normalizeCleanupDays(days) * DAY_MS;
    const customFields = new CustomFields(config.custom_fields);
    /** @type {CleanupRow[]} */
    const rows = [];

    for (const [fullId, obj] of Object.entries(objects)) {
        if (obj?.type !== 'state' || !fullId.startsWith(`${namespace}.`)) {
            continue;
        }
        const id = fullId.slice(namespace.length + 1);
        if (protectedIds.has(id)) {
            continue;
        }

        const state = states[fullId];
        // the number of days applies to every reason: recently updated states are never offered
        if (state?.ts && now - state.ts <= maxAge) {
            continue;
        }
        let reason;
        // custom fields (their target state may be anywhere outside the built-in channels): known while a row exists
        if (customFields.byTarget.has(id)) {
            reason = state?.ts ? REASON_STALE : REASON_NEVER_UPDATED;
        } else if (customFields.disabledTargets.has(id)) {
            reason = REASON_SWITCHED_OFF;
        } else if (id.startsWith(`${CUSTOM_CHANNEL}.`)) {
            // e.g. the row was removed or got another target state
            reason = REASON_UNKNOWN;
        } else if (!KNOWN_FIELD_IDS.has(id.split('.').pop() ?? '')) {
            reason = REASON_UNKNOWN;
        } else if (isSwitchedOff(id, { config, filter, fields })) {
            reason = REASON_SWITCHED_OFF;
        } else if (!state?.ts) {
            reason = REASON_NEVER_UPDATED;
        } else {
            reason = REASON_STALE;
        }

        const usedBy = Object.keys(obj.common?.custom ?? {}).sort();
        rows.push({
            // states with history / settings of other adapters must be selected on purpose
            delete: usedBy.length === 0,
            id,
            reason,
            lastUpdate: state?.ts ? formatTimestamp(state.ts) : '',
            usedBy: usedBy.join(', '),
        });
    }

    return rows.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/**
 * Selects or deselects every row of the cleanup list ("Select all" / "Deselect all" buttons).
 *
 * @param {unknown} list list shown in the admin
 * @param {boolean} selected new value of `delete`
 * @returns {Partial<CleanupRow>[]} list with the new selection, other columns unchanged
 */
function setSelection(list, selected) {
    if (!Array.isArray(list)) {
        return [];
    }
    return list.filter(row => row && typeof row === 'object').map(row => ({ ...row, delete: selected }));
}

module.exports = {
    findObsoleteStates,
    normalizeCleanupDays,
    setSelection,
    DEFAULT_CLEANUP_DAYS,
    REASON_SWITCHED_OFF,
    REASON_STALE,
    REASON_NEVER_UPDATED,
    REASON_UNKNOWN,
    SCHEDULER_ONLY_CHANNELS,
};
