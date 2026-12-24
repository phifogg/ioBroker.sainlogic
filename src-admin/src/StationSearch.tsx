import React from 'react';

import {
    Alert,
    Box,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    LinearProgress,
    Radio,
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableRow,
    TextField,
    Typography,
} from '@mui/material';
import { Search } from '@mui/icons-material';
import { I18n } from '@iobroker/gui-components';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';

import { registerTranslations } from './i18n';
import type { DiscoveredStation, SchedulerConfig } from './types';

interface StationSearchState extends ConfigGenericState {
    open: boolean;
    /** the dialog asks the instance for the default subnet */
    loading: boolean;
    /** subnet to scan as typed in the dialog */
    subnet: string;
    running: boolean;
    error: string;
    /** stations of the last search, `null` before the first one */
    stations: DiscoveredStation[] | null;
    /** IP address selected in the dialog */
    selected: string;
}

function t(word: string, ...args: (string | number)[]): string {
    return I18n.t(`sainlogic_${word}`, ...args);
}

/**
 * Button "Search weather station" of the scheduler tab. It opens a dialog with instructions and the subnet
 * to scan (the last one, `discover_subnet`, or the networks of the ioBroker host). The button "Scan" asks the
 * instance (message `discoverStations`, see lib/discovery.js) and lists the stations found; the selected one
 * fills in IP address and port.
 */
export default class StationSearch extends ConfigGeneric<ConfigGenericProps, StationSearchState> {
    constructor(props: ConfigGenericProps) {
        super(props);
        registerTranslations();
        this.state = {
            ...this.state,
            open: false,
            loading: false,
            subnet: '',
            running: false,
            error: '',
            stations: null,
            selected: '',
        };
    }

    private get instance(): string {
        return `${this.props.oContext.adapterName}.${this.props.oContext.instance}`;
    }

    private get config(): SchedulerConfig {
        return this.props.data as SchedulerConfig;
    }

    private async open(): Promise<void> {
        // the search starts with the button in the dialog only
        const saved = (this.config.discover_subnet ?? '').trim();
        this.setState({ open: true, subnet: saved, stations: null, selected: '', error: '', loading: true });
        const socket = this.props.oContext.socket;
        try {
            const alive = await socket.getState(`system.adapter.${this.instance}.alive`);
            if (!alive?.val) {
                this.setState({ loading: false, error: t('search_not_alive') });
                return;
            }
            if (!saved) {
                // default: the networks of the ioBroker host, as the adapter sees them
                const response = (await socket.sendTo(this.instance, 'getLocalSubnets', {})) as
                    { subnets?: string[] } | string | undefined;
                const subnets = typeof response === 'object' && Array.isArray(response.subnets) ? response.subnets : [];
                // the user may have typed already
                this.setState(state => ({ subnet: state.subnet || subnets.join(', ') }));
            }
        } catch {
            // the field stays empty: the adapter scans the networks of the host then
        }
        this.setState({ loading: false });
    }

    private async search(): Promise<void> {
        if (this.state.running) {
            return;
        }
        const socket = this.props.oContext.socket;
        this.setState({ running: true, error: '' });
        try {
            const alive = await socket.getState(`system.adapter.${this.instance}.alive`);
            if (!alive?.val) {
                this.setState({ running: false, error: t('search_not_alive') });
                return;
            }
            const response = (await socket.sendTo(this.instance, 'discoverStations', {
                subnet: this.state.subnet.trim(),
                port: Number(this.config.ws_port) || 45000,
            })) as { stations?: DiscoveredStation[]; error?: string } | string | undefined;

            if (typeof response === 'string' || !response) {
                // the socket answers 'timeout' or 'disconnected' by itself
                this.setState({ running: false, stations: [], error: t('search_failed', String(response ?? '')) });
            } else if (response.error) {
                this.setState({
                    running: false,
                    stations: [],
                    error: response.error === 'noStationFound' ? t('search_none') : response.error,
                });
            } else {
                const stations = response.stations ?? [];
                const configured = stations.find(s => s.ip === this.config.ws_address);
                this.setState({ running: false, stations, selected: (configured ?? stations[0])?.ip ?? '' });
            }
        } catch (error) {
            this.setState({ running: false, stations: [], error: t('search_failed', String(error)) });
        }
    }

    private async takeOver(ip: string): Promise<void> {
        const station = this.state.stations?.find(s => s.ip === ip);
        const subnet = this.state.subnet.trim();
        this.setState({ open: false });
        if (!station) {
            return;
        }
        const config = this.config;
        // one attribute at a time, like the sendTo button of jsonConfig does with `native`
        const changes: [string, unknown][] = [];
        if (config.ws_address !== station.ip) {
            changes.push(['ws_address', station.ip]);
        }
        if (Number(config.ws_port) !== station.port) {
            changes.push(['ws_port', station.port]);
        }
        if ((config.discover_subnet ?? '') !== subnet) {
            changes.push(['discover_subnet', subnet]);
        }
        for (const [attr, value] of changes) {
            await this.onChangeAsync(attr, value);
        }
        if (changes.length) {
            this.props.oContext.forceUpdate(
                changes.map(([attr]) => attr),
                this.props.data,
            );
        }
    }

    private renderStations(): React.JSX.Element | null {
        const { stations, selected } = this.state;
        if (!stations?.length) {
            return null;
        }
        const configured = this.config.ws_address;
        return (
            <>
                <Typography
                    variant="subtitle2"
                    sx={{ mt: 2 }}
                >
                    {t('search_title', stations.length)}
                </Typography>
                <TableContainer>
                    <Table size="small">
                        <TableHead>
                            <TableRow>
                                <TableCell padding="checkbox" />
                                <TableCell>{t('col_ip')}</TableCell>
                                <TableCell>{t('col_port')}</TableCell>
                                <TableCell>{t('col_firmware')}</TableCell>
                                <TableCell>{t('col_mac')}</TableCell>
                                <TableCell>{t('col_name')}</TableCell>
                                <TableCell>{t('col_method')}</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {stations.map(station => (
                                <TableRow
                                    key={station.ip}
                                    hover
                                    selected={station.ip === selected}
                                    sx={{ cursor: 'pointer' }}
                                    onClick={() => this.setState({ selected: station.ip })}
                                    onDoubleClick={() => void this.takeOver(station.ip)}
                                >
                                    <TableCell padding="checkbox">
                                        <Radio
                                            size="small"
                                            checked={station.ip === selected}
                                        />
                                    </TableCell>
                                    <TableCell>
                                        {station.ip}
                                        {station.ip === configured ? ` (${t('search_configured')})` : ''}
                                    </TableCell>
                                    <TableCell>{station.port}</TableCell>
                                    <TableCell>{station.firmware || '–'}</TableCell>
                                    <TableCell>{station.mac || '–'}</TableCell>
                                    <TableCell>{station.name || '–'}</TableCell>
                                    <TableCell>{station.method}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </TableContainer>
                <Typography
                    variant="caption"
                    sx={{ display: 'block', mt: 1, opacity: 0.7 }}
                >
                    {t('search_hint')}
                </Typography>
            </>
        );
    }

    private renderDialog(): React.JSX.Element | null {
        const { open, loading, subnet, running, error, stations, selected } = this.state;
        if (!open) {
            return null;
        }
        return (
            <Dialog
                open
                maxWidth="md"
                fullWidth
                onClose={() => this.setState({ open: false })}
            >
                <DialogTitle>{t('search_button')}</DialogTitle>
                <DialogContent>
                    <Typography
                        variant="body2"
                        sx={{ whiteSpace: 'pre-line' }}
                    >
                        {t('search_intro')}
                    </Typography>
                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mt: 2 }}>
                        <TextField
                            fullWidth
                            size="small"
                            variant="standard"
                            label={t('search_subnet')}
                            placeholder="192.168.3.0/24"
                            helperText={t('search_subnet_help')}
                            value={subnet}
                            disabled={running || loading}
                            onChange={e => this.setState({ subnet: e.target.value })}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && !loading) {
                                    void this.search();
                                }
                            }}
                        />
                        <Button
                            variant="outlined"
                            startIcon={<Search />}
                            disabled={running || loading}
                            sx={{ flexShrink: 0, mt: 1 }}
                            onClick={() => void this.search()}
                        >
                            {t('search_start')}
                        </Button>
                    </Box>
                    {running ? (
                        <Box sx={{ mt: 2 }}>
                            <LinearProgress />
                            <Typography
                                variant="caption"
                                sx={{ display: 'block', mt: 0.5, opacity: 0.7 }}
                            >
                                {t('search_running')}
                            </Typography>
                        </Box>
                    ) : null}
                    {error && !running ? (
                        <Alert
                            severity="warning"
                            sx={{ mt: 2 }}
                        >
                            {error}
                        </Alert>
                    ) : null}
                    {running ? null : this.renderStations()}
                </DialogContent>
                <DialogActions>
                    <Button
                        variant="contained"
                        disabled={running || !selected || !stations?.length}
                        onClick={() => void this.takeOver(selected)}
                    >
                        {t('search_apply')}
                    </Button>
                    <Button
                        variant="outlined"
                        color="inherit"
                        onClick={() => this.setState({ open: false })}
                    >
                        {t('cancel')}
                    </Button>
                </DialogActions>
            </Dialog>
        );
    }

    renderItem(): React.JSX.Element {
        return (
            <Box>
                <Button
                    variant="outlined"
                    disabled={!!this.props.disabled}
                    startIcon={<Search />}
                    onClick={() => void this.open()}
                >
                    {t('search_button')}
                </Button>
                {this.renderDialog()}
            </Box>
        );
    }
}
