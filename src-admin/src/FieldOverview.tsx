import React from 'react';

import {
    Alert,
    Autocomplete,
    Box,
    Button,
    Chip,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    IconButton,
    InputAdornment,
    LinearProgress,
    MenuItem,
    Switch,
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableRow,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Tooltip,
    Typography,
} from '@mui/material';
import { Edit, Search } from '@mui/icons-material';
import { I18n } from '@iobroker/gui-components';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';

import {
    channelOf,
    checkCustomFieldId,
    CUSTOM_FIELD_SOURCES,
    customFieldId,
    customFieldTarget,
    FieldStatusResolver,
    findCustomField,
    isActive,
    notReceivedCustomFields,
    notReceivedFields,
    setCustomField,
    setFieldSwitch,
    type FieldStatus,
} from './fieldStatus';
import { registerTranslations } from './i18n';
import type { CustomFieldOptions, FieldConfig, FieldRegistryEntry } from './types';

type StatusFilter = 'all' | 'active' | 'off' | 'unknown';

interface FieldOverviewState extends ConfigGenericState {
    fields: FieldRegistryEntry[] | null;
    error: string;
    units: Record<string, string>;
    values: Record<string, ioBroker.State | null | undefined>;
    search: string;
    statusFilter: StatusFilter;
    now: number;
    /** custom field being edited in the dialog */
    editing: {
        field: FieldRegistryEntry;
        kind: string;
        unit: string;
        /** target state as typed, empty for weather.custom.<key> */
        id: string;
        /** target state before the dialog was opened */
        previous: string;
    } | null;
}

interface OverviewRow {
    field: FieldRegistryEntry;
    status: FieldStatus;
    /** switch of a built-in field or of the custom field of an unknown key, `null` if there is none */
    switchedOn: boolean | null;
    /** unknown key of a listener protocol: can be stored as a custom field */
    customizable: boolean;
    target: string | null;
    channel: string;
}

const STATUS_COLOR: Record<FieldStatus, 'success' | 'default' | 'warning' | 'info'> = {
    active: 'success',
    custom: 'info',
    offGroup: 'default',
    offTable: 'default',
    offMode: 'default',
    customOff: 'default',
    unknown: 'warning',
};

function t(word: string, ...args: (string | number)[]): string {
    return I18n.t(`sainlogic_${word}`, ...args);
}

/**
 * Overview of every field received from the station (state `info.fields`) and every field of the field
 * table: switch, status under the current (possibly unsaved) settings of the tab, target state and live value.
 */
export default class FieldOverview extends ConfigGeneric<ConfigGenericProps, FieldOverviewState> {
    private subscribed: string[] = [];
    private clock: ReturnType<typeof setInterval> | null = null;

    constructor(props: ConfigGenericProps) {
        super(props);
        registerTranslations();
        this.state = {
            ...this.state,
            fields: null,
            error: '',
            units: {},
            values: {},
            search: '',
            statusFilter: 'all',
            now: Date.now(),
            editing: null,
        };
    }

    private get namespace(): string {
        return `${this.props.oContext.adapterName}.${this.props.oContext.instance}`;
    }

    async componentDidMount(): Promise<void> {
        await super.componentDidMount();
        const socket = this.props.oContext.socket;
        const ns = this.namespace;
        try {
            const [registry, objects, states] = await Promise.all([
                socket.getState(`${ns}.info.fields`),
                socket.getObjectViewSystem('state', `${ns}.`, `${ns}.香`),
                socket.getForeignStates(`${ns}.*`),
            ]);
            const units: Record<string, string> = {};
            for (const [id, obj] of Object.entries(objects)) {
                const unit = (obj as ioBroker.StateObject).common?.unit;
                if (unit) {
                    units[id] = unit;
                }
            }
            this.setState({ fields: this.parseFields(registry), units, values: states });

            await socket.subscribeState(`${ns}.info.fields`, this.onRegistryChange);
            this.subscribed.push(`${ns}.info.fields`);
            await this.subscribeTargets();
        } catch (error) {
            this.setState({ error: String(error), fields: [] });
        }
        this.clock = setInterval(() => this.setState({ now: Date.now() }), 30_000);
    }

    componentWillUnmount(): void {
        if (this.clock) {
            clearInterval(this.clock);
            this.clock = null;
        }
        const socket = this.props.oContext.socket;
        socket.unsubscribeState(`${this.namespace}.info.fields`, this.onRegistryChange);
        const targets = this.subscribed.filter(id => !id.endsWith('.info.fields'));
        if (targets.length) {
            socket.unsubscribeState(targets, this.onValueChange);
        }
        this.subscribed = [];
        super.componentWillUnmount();
    }

    private parseFields(state: ioBroker.State | null | undefined): FieldRegistryEntry[] {
        if (!state?.val) {
            return [];
        }
        try {
            const list = JSON.parse(String(state.val));
            return Array.isArray(list)
                ? list.filter((e: FieldRegistryEntry) => typeof e?.source === 'string' && typeof e?.key === 'string')
                : [];
        } catch {
            return [];
        }
    }

    private onRegistryChange = (_id: string, state: ioBroker.State | null | undefined): void => {
        this.setState({ fields: this.parseFields(state) }, () => void this.subscribeTargets());
    };

    private onValueChange = (id: string, state: ioBroker.State | null | undefined): void => {
        this.setState(prev => ({ values: { ...prev.values, [id]: state } }));
    };

    /** subscribes the target states of all received fields, also the ones of fields that are switched off */
    private async subscribeTargets(): Promise<void> {
        const ns = this.namespace;
        const ids = new Set<string>();
        for (const field of this.state.fields ?? []) {
            for (const target of field.targets ?? []) {
                ids.add(`${ns}.${target}`);
            }
            if (!field.datafield && !field.protocolKey && CUSTOM_FIELD_SOURCES.includes(field.source)) {
                // the state of a custom field that is switched on before saving
                ids.add(`${ns}.${customFieldId(field.key)}`);
            }
        }
        // custom fields with a chosen target state
        for (const row of (this.props.data as FieldConfig).custom_fields ?? []) {
            if (row && typeof row.key === 'string') {
                ids.add(`${ns}.${customFieldTarget(row, this.customOptions.reservedChannels)}`);
            }
        }
        const fresh = [...ids].filter(id => !this.subscribed.includes(id));
        if (fresh.length) {
            this.subscribed.push(...fresh);
            await this.props.oContext.socket.subscribeState(fresh, this.onValueChange);
        }
    }

    private buildRows(): OverviewRow[] {
        const config = this.props.data as FieldConfig;
        const resolver = new FieldStatusResolver(config, this.customOptions.reservedChannels);
        const all = this.state.fields ?? [];
        const notReceived = notReceivedFields(config.field_table, all);
        const shown = [...all, ...notReceived];
        const fields = [
            ...all.filter(field => !field.protocolKey),
            ...notReceived,
            ...notReceivedCustomFields(config.custom_fields, shown),
        ];
        return fields.map(field => {
            const { status, target } = resolver.resolve(field);
            const customizable = !field.datafield && CUSTOM_FIELD_SOURCES.includes(field.source);
            let switchedOn: boolean | null = null;
            if (field.datafield) {
                switchedOn = resolver.isSwitchedOn(field.source, field.key);
            } else if (customizable) {
                switchedOn = resolver.isCustomSwitchedOn(field.source, field.key);
            }
            return { field, status, switchedOn, customizable, target, channel: channelOf(target) };
        });
    }

    private onSwitch(row: OverviewRow, enabled: boolean): void {
        const config = this.props.data as FieldConfig;
        // ConfigGeneric.onChange: in the instance settings, props.onChange expects the whole data object
        if (row.customizable) {
            void this.onChange('custom_fields', setCustomField(config.custom_fields, row.field, { enabled }));
        } else {
            void this.onChange('field_table', setFieldSwitch(config.field_table, row.field, enabled));
        }
    }

    private get customOptions(): CustomFieldOptions {
        // jsonConfig: properties of a custom component belong in `custom`
        const schema = ((this.props.schema as { custom?: Partial<CustomFieldOptions> }).custom ?? {}) as Partial<CustomFieldOptions>;
        return {
            kinds: Array.isArray(schema.kinds) ? schema.kinds : [],
            units: Array.isArray(schema.units) ? schema.units : [],
            reservedChannels: Array.isArray(schema.reservedChannels) ? schema.reservedChannels : [],
        };
    }

    private kindLabel(kind: string | undefined): string {
        const option = this.customOptions.kinds.find(k => k.value === kind);
        return option ? I18n.t(option.label) : (kind ?? '');
    }

    private openEditor(field: FieldRegistryEntry): void {
        const row = findCustomField((this.props.data as FieldConfig).custom_fields, field.source, field.key);
        const previous = row
            ? customFieldTarget(row, this.customOptions.reservedChannels)
            : customFieldId(field.key);
        this.setState({
            editing: {
                field,
                kind: row?.kind ?? field.suggestion?.kind ?? 'number',
                unit: row?.unit ?? field.suggestion?.unit ?? '',
                id: previous === customFieldId(field.key) ? '' : previous,
                previous,
            },
        });
    }

    /** target state typed in the dialog and what is wrong with it */
    private checkEditorId(): { id: string; error: string } {
        const editing = this.state.editing!;
        const id = editing.id.trim() || customFieldId(editing.field.key);
        const { reservedChannels } = this.customOptions;
        const problem = checkCustomFieldId(id, reservedChannels);
        if (problem) {
            return { id, error: t(`id_${problem}`) };
        }
        // two keys writing the same state: the adapter would use weather.custom.<key> for the second one
        const used = ((this.props.data as FieldConfig).custom_fields ?? []).some(
            row => row?.key !== editing.field.key && customFieldTarget(row, reservedChannels) === id,
        );
        return { id, error: used ? t('id_used') : '' };
    }

    private saveEditor(): void {
        const editing = this.state.editing;
        if (!editing) {
            return;
        }
        const { id, error } = this.checkEditorId();
        if (error) {
            return;
        }
        const config = this.props.data as FieldConfig;
        const unit = editing.kind === 'number' ? editing.unit.trim() : '';
        void this.onChange(
            'custom_fields',
            setCustomField(config.custom_fields, editing.field, { kind: editing.kind, unit, id }),
        );
        this.setState({ editing: null }, () => void this.subscribeTargets());
    }

    private renderEditor(): React.JSX.Element | null {
        const editing = this.state.editing;
        if (!editing) {
            return null;
        }
        const { kinds, units } = this.customOptions;
        const sample = editing.field.sample;
        const check = this.checkEditorId();
        // ioBroker cannot rename a state: a new one is created, the old one stays with its values
        const previousId = `${this.namespace}.${editing.previous}`;
        const moved =
            !check.error &&
            check.id !== editing.previous &&
            (previousId in this.state.units || this.state.values[previousId] != null);
        return (
            <Dialog
                open
                maxWidth="xs"
                fullWidth
                onClose={() => this.setState({ editing: null })}
            >
                <DialogTitle>{t('edit_title', editing.field.key)}</DialogTitle>
                <DialogContent>
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
                        <TextField
                            select
                            variant="standard"
                            label={t('kind')}
                            value={editing.kind}
                            onChange={e => this.setState({ editing: { ...editing, kind: e.target.value } })}
                            helperText={editing.kind === 'number' || editing.kind === 'text' ? '' : t('kind_hint')}
                        >
                            {kinds.map(kind => (
                                <MenuItem
                                    key={kind.value}
                                    value={kind.value}
                                >
                                    {I18n.t(kind.label)}
                                </MenuItem>
                            ))}
                        </TextField>
                        {editing.kind === 'number' ? (
                            <Autocomplete
                                freeSolo
                                options={units}
                                value={editing.unit}
                                onInputChange={(_e, value) => this.setState({ editing: { ...editing, unit: value } })}
                                renderInput={params => (
                                    <TextField
                                        {...params}
                                        variant="standard"
                                        label={t('unit')}
                                    />
                                )}
                            />
                        ) : null}
                        <TextField
                            variant="standard"
                            label={t('col_target')}
                            value={editing.id}
                            placeholder={customFieldId(editing.field.key)}
                            onChange={e => this.setState({ editing: { ...editing, id: e.target.value } })}
                            error={!!check.error}
                            helperText={check.error || t('id_hint')}
                            slotProps={{
                                input: {
                                    sx: { fontFamily: 'monospace' },
                                    startAdornment: (
                                        <InputAdornment position="start">{`${this.namespace}.`}</InputAdornment>
                                    ),
                                },
                                inputLabel: { shrink: true },
                            }}
                        />
                        {moved ? (
                            <Alert severity="warning">{t('id_moved', `${this.namespace}.${editing.previous}`)}</Alert>
                        ) : null}
                        {sample !== null && sample !== undefined && sample !== '' ? (
                            <Typography variant="body2">
                                {t('example')}: {String(sample)}
                            </Typography>
                        ) : null}
                    </Box>
                </DialogContent>
                <DialogActions>
                    <Button
                        variant="contained"
                        disabled={!!check.error}
                        onClick={() => this.saveEditor()}
                    >
                        {t('ok')}
                    </Button>
                    <Button
                        variant="outlined"
                        color="inherit"
                        onClick={() => this.setState({ editing: null })}
                    >
                        {t('cancel')}
                    </Button>
                </DialogActions>
            </Dialog>
        );
    }

    private matches(row: OverviewRow): boolean {
        const filter = this.state.statusFilter;
        if (filter === 'active' && !isActive(row.status)) {
            return false;
        }
        if (filter === 'off' && (isActive(row.status) || row.status === 'unknown')) {
            return false;
        }
        if (filter === 'unknown' && row.status !== 'unknown' && row.status !== 'custom' && row.status !== 'customOff') {
            return false;
        }
        const search = this.state.search.trim().toLowerCase();
        if (!search) {
            return true;
        }
        return [row.field.key, row.field.source, row.field.datafield ?? '', row.target ?? ''].some(text =>
            text.toLowerCase().includes(search),
        );
    }

    private formatValue(row: OverviewRow): string {
        const ns = this.namespace;
        const id = row.target ? `${ns}.${row.target}` : null;
        const state = id ? this.state.values[id] : undefined;
        if (state && state.val !== null && state.val !== undefined) {
            const unit = this.state.units[id!];
            let text = String(state.val);
            if (typeof state.val === 'number') {
                text = state.val.toLocaleString(I18n.getLanguage(), { maximumFractionDigits: 3 });
            }
            return unit ? `${text} ${unit}` : text;
        }
        // no state (yet): the raw value as received from the station
        if (row.field.sample !== null && row.field.sample !== undefined) {
            return `${String(row.field.sample)} (${t('raw')})`;
        }
        return '–';
    }

    private formatAge(row: OverviewRow): string {
        const id = row.target ? `${this.namespace}.${row.target}` : null;
        const ts = Math.max((id && this.state.values[id]?.ts) || 0, row.field.lastSeen || 0);
        if (row.field.notReceived) {
            return t('not_received');
        }
        if (!ts) {
            return '–';
        }
        const seconds = Math.round((ts - this.state.now) / 1000);
        const format = new Intl.RelativeTimeFormat(I18n.getLanguage(), { numeric: 'auto' });
        const abs = Math.abs(seconds);
        if (abs < 60) {
            return format.format(Math.min(seconds, 0), 'second');
        }
        if (abs < 3600) {
            return format.format(Math.round(seconds / 60), 'minute');
        }
        if (abs < 86400) {
            return format.format(Math.round(seconds / 3600), 'hour');
        }
        return format.format(Math.round(seconds / 86400), 'day');
    }

    private renderTarget(row: OverviewRow): React.JSX.Element {
        const target = row.target ? (
            // the channel is the group header, the full ID is in the tooltip
            <Tooltip title={`${this.namespace}.${row.target}`}>
                <Box
                    component="span"
                    sx={{ fontFamily: 'monospace' }}
                >
                    {row.target.substring(row.channel.length + 1)}
                </Box>
            </Tooltip>
        ) : (
            <span>–</span>
        );
        if (!row.customizable) {
            return target;
        }
        const custom = findCustomField((this.props.data as FieldConfig).custom_fields, row.field.source, row.field.key);
        const kind = custom ? this.kindLabel(custom.kind) : '';
        const unit = custom?.kind === 'number' && custom.unit ? ` (${custom.unit})` : '';
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box>
                    {target}
                    {custom ? (
                        <Typography
                            variant="caption"
                            component="div"
                            sx={{ opacity: 0.7 }}
                        >
                            {kind}
                            {unit}
                        </Typography>
                    ) : null}
                </Box>
                <Tooltip title={t('edit')}>
                    <span>
                        <IconButton
                            size="small"
                            disabled={!!this.props.disabled}
                            onClick={() => this.openEditor(row.field)}
                        >
                            <Edit fontSize="small" />
                        </IconButton>
                    </span>
                </Tooltip>
            </Box>
        );
    }

    private renderStatus(status: FieldStatus): React.JSX.Element {
        return (
            <Tooltip title={t(`status_${status}_hint`)}>
                <Chip
                    size="small"
                    color={STATUS_COLOR[status]}
                    variant={isActive(status) ? 'filled' : 'outlined'}
                    label={t(`status_${status}`)}
                />
            </Tooltip>
        );
    }

    renderItem(): React.JSX.Element {
        if (this.state.fields === null) {
            return <LinearProgress />;
        }

        const rows = this.buildRows();
        const visible = rows.filter(row => this.matches(row));
        const groups = new Map<string, OverviewRow[]>();
        for (const row of visible) {
            const list = groups.get(row.channel) ?? [];
            list.push(row);
            groups.set(row.channel, list);
        }
        // unknown keys without a state last
        const channels = [...groups.keys()].sort((a, b) =>
            a && b ? a.localeCompare(b, 'en', { numeric: true }) : a ? -1 : b ? 1 : 0,
        );
        const active = rows.filter(row => isActive(row.status)).length;
        // the source column only helps if fields of several protocols were received
        const showSource = new Set(rows.map(row => row.field.source)).size > 1;
        const columns = showSource ? 7 : 6;

        return (
            <Box sx={{ width: '100%', minWidth: 0 }}>
                {this.state.error ? (
                    <Alert severity="error" sx={{ mb: 1 }}>
                        {this.state.error}
                    </Alert>
                ) : null}
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 1 }}>
                    <TextField
                        size="small"
                        variant="standard"
                        placeholder={t('search')}
                        value={this.state.search}
                        onChange={e => this.setState({ search: e.target.value })}
                        slotProps={{
                            input: {
                                startAdornment: (
                                    <InputAdornment position="start">
                                        <Search fontSize="small" />
                                    </InputAdornment>
                                ),
                            },
                        }}
                    />
                    <ToggleButtonGroup
                        size="small"
                        exclusive
                        value={this.state.statusFilter}
                        onChange={(_e, value: StatusFilter | null) => value && this.setState({ statusFilter: value })}
                    >
                        <ToggleButton value="all">{t('filter_all')}</ToggleButton>
                        <ToggleButton value="active">{t('filter_active')}</ToggleButton>
                        <ToggleButton value="off">{t('filter_off')}</ToggleButton>
                        <ToggleButton value="unknown">{t('filter_unknown')}</ToggleButton>
                    </ToggleButtonGroup>
                    <Typography variant="body2" sx={{ opacity: 0.7 }}>
                        {t('summary', rows.filter(row => !row.field.notReceived).length, active)}
                    </Typography>
                </Box>

                {!rows.length ? (
                    <Alert severity="info">{t('no_fields')}</Alert>
                ) : (
                    <TableContainer sx={{ maxWidth: '100%', overflowX: 'auto' }}>
                        <Table size="small">
                            <TableHead>
                                <TableRow>
                                    <TableCell padding="checkbox">{t('col_switch')}</TableCell>
                                    <TableCell>{t('col_status')}</TableCell>
                                    <TableCell>{t('col_key')}</TableCell>
                                    {showSource ? <TableCell>{t('col_source')}</TableCell> : null}
                                    <TableCell>{t('col_target')}</TableCell>
                                    <TableCell align="right">{t('col_value')}</TableCell>
                                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                                        {t('col_received')}
                                    </TableCell>
                                </TableRow>
                            </TableHead>
                            <TableBody>
                                {channels.map(channel => (
                                    <React.Fragment key={channel || '_'}>
                                        <TableRow>
                                            <TableCell
                                                colSpan={columns}
                                                sx={{ fontWeight: 'bold', backgroundColor: 'action.hover' }}
                                            >
                                                {channel || t('channel_none')} ({groups.get(channel)!.length})
                                            </TableCell>
                                        </TableRow>
                                        {groups.get(channel)!.map(row => (
                                            <TableRow
                                                key={`${row.field.source}/${row.field.key}`}
                                                sx={{ opacity: isActive(row.status) ? 1 : 0.6 }}
                                            >
                                                <TableCell padding="checkbox">
                                                    {row.switchedOn === null ? null : (
                                                        <Switch
                                                            size="small"
                                                            checked={row.switchedOn}
                                                            disabled={!!this.props.disabled}
                                                            onChange={(_e, checked) => this.onSwitch(row, checked)}
                                                            slotProps={{ input: { 'aria-label': row.field.key } }}
                                                        />
                                                    )}
                                                </TableCell>
                                                <TableCell>{this.renderStatus(row.status)}</TableCell>
                                                <TableCell sx={{ fontFamily: 'monospace' }}>{row.field.key}</TableCell>
                                                {showSource ? <TableCell>{row.field.source}</TableCell> : null}
                                                <TableCell>{this.renderTarget(row)}</TableCell>
                                                <TableCell align="right">{this.formatValue(row)}</TableCell>
                                                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                                                    {this.formatAge(row)}
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                    </React.Fragment>
                                ))}
                            </TableBody>
                        </Table>
                    </TableContainer>
                )}
                <Typography variant="caption" sx={{ display: 'block', mt: 1, opacity: 0.7 }}>
                    {t('hint')}
                </Typography>
                {this.renderEditor()}
            </Box>
        );
    }
}
