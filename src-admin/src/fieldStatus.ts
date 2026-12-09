/**
 * Status of a received field under the current (possibly unsaved) adapter config.
 *
 * Mirrors the decisions of the adapter: lib/fieldfilter.js (built-in fields) and lib/customfields.js
 * (unknown keys stored in weather.custom). Keep both in sync.
 */
import type { CustomFieldRow, FieldConfig, FieldRegistryEntry, FieldTableRow } from './types';

export type FieldStatus =
    /** written to its state */
    | 'active'
    /** the channel group (tab "Fields") is switched off */
    | 'offGroup'
    /** switched off in the field table */
    | 'offTable'
    /** no table row and the field mode is "only fields enabled in the table" */
    | 'offMode'
    /** unknown key, written to weather.custom as a custom field */
    | 'custom'
    /** unknown key with a switched off custom field row */
    | 'customOff'
    /** unknown key, not written */
    | 'unknown';

export const CUSTOM_CHANNEL = 'weather.custom';

/** only the listener protocols send keys by name (CUSTOM_FIELD_SOURCES in lib/customfields.js) */
export const CUSTOM_FIELD_SOURCES = ['wunderground', 'ecowitt'];

// same as CHANNEL_GROUPS in lib/fieldfilter.js
const CHANNEL_GROUPS: { prefix: string; config: 'fields_current' | 'fields_daily' | 'fields_sensorinfo' }[] = [
    { prefix: 'weather.current.', config: 'fields_current' },
    { prefix: 'weather.daily.', config: 'fields_daily' },
    { prefix: 'weather.info.', config: 'fields_sensorinfo' },
];

function rowKey(source: string, key: string): string {
    return `${source}\u0000${key}`;
}

/** same as sanitizeKey + suggestCustomField(...).id in lib/customfields.js */
export function customFieldId(key: string): string {
    return `${CUSTOM_CHANNEL}.${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

// same as CUSTOM_ID_PATTERN in lib/customfields.js
const CUSTOM_ID_PATTERN = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;

/**
 * Same as checkCustomFieldId in lib/customfields.js; the reserved channels (built-in fields, instance
 * states) come from the schema of the component, a test compares them with RESERVED_CHANNELS.
 */
export function checkCustomFieldId(id: string, reserved: string[]): 'format' | 'reserved' | null {
    if (!CUSTOM_ID_PATTERN.test(id)) {
        return 'format';
    }
    if (reserved.some(channel => id === channel || id.startsWith(`${channel}.`))) {
        return 'reserved';
    }
    return null;
}

/** same as customFieldTarget in lib/customfields.js */
export function customFieldTarget(row: Pick<CustomFieldRow, 'key' | 'id'>, reserved: string[]): string {
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    return id && !checkCustomFieldId(id, reserved) ? id : customFieldId(row.key);
}

export function isActive(status: FieldStatus): boolean {
    return status === 'active' || status === 'custom';
}

export class FieldStatusResolver {
    private readonly tableMode: boolean;
    private readonly disabledPrefixes: string[];
    private readonly rows = new Map<string, boolean>();
    private readonly customRows = new Map<string, { enabled: boolean; target: string }>();

    constructor(config: FieldConfig, reserved: string[] = []) {
        this.tableMode = config.field_mode === 'table';
        // switches missing in configs of earlier versions mean "on"
        this.disabledPrefixes = CHANNEL_GROUPS.filter(group => config[group.config] === false).map(g => g.prefix);

        for (const row of (Array.isArray(config.field_table) ? config.field_table : []) as FieldTableRow[]) {
            if (typeof row?.source !== 'string' || typeof row?.key !== 'string' || !row.key) {
                continue;
            }
            const id = rowKey(row.source, row.key);
            // first row wins if a field was entered twice
            if (!this.rows.has(id)) {
                this.rows.set(id, row.enabled !== false);
            }
        }

        // like the constructor of CustomFields: two different keys must not share a target state
        const owners = new Map<string, string>();
        for (const row of (Array.isArray(config.custom_fields) ? config.custom_fields : []) as CustomFieldRow[]) {
            if (typeof row?.source !== 'string' || typeof row?.key !== 'string' || !row.key) {
                continue;
            }
            const id = rowKey(row.source, row.key);
            // custom fields must be switched on explicitly; an enabled row wins over a disabled duplicate
            if (this.customRows.get(id)?.enabled) {
                continue;
            }
            let target = customFieldTarget(row, reserved);
            const enabled = row.enabled === true;
            if (enabled && owners.has(target) && owners.get(target) !== row.key) {
                target = customFieldId(row.key);
            }
            if (enabled) {
                owners.set(target, row.key);
            }
            this.customRows.set(id, { enabled, target });
        }
    }

    /** the switch of an unknown key: whether its custom field is switched on */
    isCustomSwitchedOn(source: string, key: string): boolean {
        return this.customRows.get(rowKey(source, key))?.enabled === true;
    }

    /** the switch of a built-in field: its table row, or the field mode if it has none */
    isSwitchedOn(source: string, key: string): boolean {
        return this.rows.get(rowKey(source, key)) ?? !this.tableMode;
    }

    /** status of one target state of a built-in field */
    private targetStatus(source: string, key: string, target: string): FieldStatus {
        if (this.disabledPrefixes.some(prefix => `${target}.`.startsWith(prefix))) {
            return 'offGroup';
        }
        const row = this.rows.get(rowKey(source, key));
        if (row != null) {
            return row ? 'active' : 'offTable';
        }
        return this.tableMode ? 'offMode' : 'active';
    }

    /** status of a received field and the state it is (or would be) written to */
    resolve(field: FieldRegistryEntry): { status: FieldStatus; target: string | null } {
        if (!field.datafield) {
            // unknown keys: only the listener writes custom fields
            const custom = this.customRows.get(rowKey(field.source, field.key));
            if (!custom) {
                return { status: 'unknown', target: null };
            }
            return { status: custom.enabled ? 'custom' : 'customOff', target: custom.target };
        }

        const targets = field.targets.length ? field.targets : [];
        if (!targets.length) {
            return { status: this.tableMode ? 'offMode' : 'active', target: null };
        }
        // a field is shown as active if one of its targets is written
        let first: { status: FieldStatus; target: string } | null = null;
        for (const target of targets) {
            const status = this.targetStatus(field.source, field.key, target);
            if (status === 'active') {
                return { status, target };
            }
            first ??= { status, target };
        }
        return first!;
    }
}

/** channel of a target state for grouping, e.g. `weather.current` or `weather.info.3` */
export function channelOf(target: string | null): string {
    if (!target) {
        return '';
    }
    const pos = target.lastIndexOf('.');
    return pos > 0 ? target.substring(0, pos) : '';
}

/**
 * Sets the switch of a built-in field in `native.field_table`. Other rows stay as they are; a new row
 * also gets the informational columns (datapoint, target states) like the former "Load received fields".
 */
export function setFieldSwitch(
    table: FieldTableRow[] | undefined,
    field: FieldRegistryEntry,
    enabled: boolean,
): FieldTableRow[] {
    const rows = Array.isArray(table) ? table.filter(row => row && typeof row === 'object') : [];
    let found = false;
    const result = rows.map(row => {
        if (row.source === field.source && row.key === field.key) {
            found = true;
            return { ...row, enabled };
        }
        return row;
    });
    if (!found) {
        result.push({
            enabled,
            source: field.source,
            key: field.key,
            datafield: field.datafield ?? '',
            targets: field.targets.join(', '),
        });
    }
    return result.sort(
        (a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key, 'en', { numeric: true }),
    );
}

/**
 * Fields with a row in `native.field_table` that are not in `info.fields` (any more), e.g. a sensor that
 * was removed: shown in the overview so their switch is not hidden.
 */
export function notReceivedFields(table: FieldTableRow[] | undefined, fields: FieldRegistryEntry[]): FieldRegistryEntry[] {
    const received = new Set(fields.map(field => rowKey(field.source, field.key)));
    const seen = new Set<string>();
    const result: FieldRegistryEntry[] = [];
    for (const row of Array.isArray(table) ? table : []) {
        if (typeof row?.source !== 'string' || typeof row?.key !== 'string' || !row.key) {
            continue;
        }
        const id = rowKey(row.source, row.key);
        if (received.has(id) || seen.has(id)) {
            continue;
        }
        seen.add(id);
        result.push({
            source: row.source,
            key: row.key,
            // rows of unknown keys (datafield '') were switches of built-in fields as well
            datafield: row.datafield || row.key,
            targets: String(row.targets ?? '')
                .split(',')
                .map(target => target.trim())
                .filter(Boolean),
            sample: null,
            firstSeen: 0,
            lastSeen: 0,
            notReceived: true,
        });
    }
    return result;
}

/** the row of a custom field, if there is one (the first one, like mergeCustomFields kept it) */
export function findCustomField(
    table: CustomFieldRow[] | undefined,
    source: string,
    key: string,
): CustomFieldRow | undefined {
    return (Array.isArray(table) ? table : []).find(row => row?.source === source && row?.key === key);
}

/**
 * Creates or changes the row of an unknown key in `native.custom_fields`. A new row starts with the
 * suggestion of the adapter (info.fields), like the former button "Load unknown fields".
 */
export function setCustomField(
    table: CustomFieldRow[] | undefined,
    field: FieldRegistryEntry,
    change: Partial<Pick<CustomFieldRow, 'enabled' | 'kind' | 'unit' | 'id'>>,
): CustomFieldRow[] {
    const rows = Array.isArray(table) ? table.filter(row => row && typeof row === 'object') : [];
    const sample = field.sample === null || field.sample === undefined ? undefined : String(field.sample);
    let found = false;
    const result = rows.map(row => {
        if (found || row.source !== field.source || row.key !== field.key) {
            return row;
        }
        found = true;
        return { ...row, ...change, ...(sample !== undefined ? { sample } : {}) };
    });
    if (!found) {
        result.push({
            enabled: false,
            source: field.source,
            key: field.key,
            id: customFieldId(field.key),
            kind: field.suggestion?.kind ?? 'number',
            unit: field.suggestion?.unit ?? '',
            sample: sample ?? '',
            ...change,
        });
    }
    return result.sort(
        (a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key, 'en', { numeric: true }),
    );
}

/** custom fields of keys that are not in `info.fields` (any more), shown like notReceivedFields */
export function notReceivedCustomFields(
    table: CustomFieldRow[] | undefined,
    fields: FieldRegistryEntry[],
): FieldRegistryEntry[] {
    const received = new Set(fields.map(field => rowKey(field.source, field.key)));
    const seen = new Set<string>();
    const result: FieldRegistryEntry[] = [];
    for (const row of Array.isArray(table) ? table : []) {
        if (!CUSTOM_FIELD_SOURCES.includes(row?.source) || typeof row?.key !== 'string' || !row.key) {
            continue;
        }
        const id = rowKey(row.source, row.key);
        if (received.has(id) || seen.has(id)) {
            continue;
        }
        seen.add(id);
        result.push({
            source: row.source,
            key: row.key,
            datafield: null,
            targets: [],
            sample: row.sample ?? null,
            firstSeen: 0,
            lastSeen: 0,
            notReceived: true,
        });
    }
    return result;
}
