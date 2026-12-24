/** One entry of the json state `info.fields`, see lib/fieldregistry.js */
export interface FieldRegistryEntry {
    /** wunderground | ecowitt | scheduler | gateway */
    source: string;
    /** raw key as sent by the station */
    key: string;
    /** mapped DATAFIELDS id, `null` if the key is unknown */
    datafield: string | null;
    /** state IDs relative to the adapter namespace the key was written to */
    targets: string[];
    sample: string | number | boolean | null;
    firstSeen: number;
    lastSeen: number;
    /** upload protocol parameter (PASSWORD, rtfreq, ...), never written to a state */
    protocolKey?: boolean;
    suggestion?: { id: string; kind: string; unit?: string };
    /** only in the overview: a row of the field table that is not in info.fields */
    notReceived?: boolean;
}

export interface FieldTableRow {
    enabled?: boolean;
    source: string;
    key: string;
    /** informational */
    datafield?: string;
    /** informational: target states, comma separated */
    targets?: string;
}

/** row of `native.custom_fields`, see CustomFieldRow in lib/customfields.js */
export interface CustomFieldRow {
    enabled?: boolean;
    source: string;
    key: string;
    kind?: string;
    unit?: string;
    /** target state, always weather.custom.<sanitized key> */
    id?: string;
    /** value received when the row was created */
    sample?: string;
}

/** kinds and units of custom fields, passed by the schema of the component (admin/jsonConfig.json) */
export interface CustomFieldOptions {
    kinds: { value: string; label: string }[];
    units: string[];
    /** channels a custom target state must not be placed in (RESERVED_CHANNELS in lib/customfields.js) */
    reservedChannels: string[];
}

/** the part of the adapter config (native) the field overview reads */
export interface FieldConfig {
    field_mode?: string;
    fields_current?: boolean;
    fields_daily?: boolean;
    fields_sensorinfo?: boolean;
    field_table?: FieldTableRow[];
    custom_fields?: CustomFieldRow[];
}

/** station found by the message `discoverStations`, see Station in lib/discovery.js */
export interface DiscoveredStation {
    ip: string;
    port: number;
    firmware: string;
    mac: string;
    name: string;
    /** 'broadcast', 'scan' or 'broadcast, scan' */
    method: string;
}

/** the part of the adapter config (native) the station search reads and writes */
export interface SchedulerConfig {
    ws_address?: string;
    ws_port?: number | string;
    discover_subnet?: string;
}
