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

export function isActive(status: FieldStatus): boolean {
    return status === 'active' || status === 'custom';
}

export class FieldStatusResolver {
    private readonly tableMode: boolean;
    private readonly disabledPrefixes: string[];
    private readonly rows = new Map<string, boolean>();
    private readonly customRows = new Map<string, boolean>();

    constructor(config: FieldConfig) {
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

        for (const row of (Array.isArray(config.custom_fields) ? config.custom_fields : []) as CustomFieldRow[]) {
            if (typeof row?.source !== 'string' || typeof row?.key !== 'string' || !row.key) {
                continue;
            }
            const id = rowKey(row.source, row.key);
            // custom fields must be switched on explicitly; an enabled row wins over a disabled duplicate
            this.customRows.set(id, this.customRows.get(id) === true || row.enabled === true);
        }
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
            const target = customFieldId(field.key);
            if (custom === true) {
                return { status: 'custom', target };
            }
            return { status: custom === false ? 'customOff' : 'unknown', target: custom === false ? target : null };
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
