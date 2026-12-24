/* jslint node: true */

'use strict';

/*
 * Finds weather stations that speak the Fine Offset / Ecowitt LAN API (the protocol of the scheduler).
 *
 * Two ways, both read-only:
 * - broadcast: CMD_BROADCAST (0x12) as UDP broadcast to port 46000. Stations that support it answer with
 *   MAC, IP, port and name. Broadcasts stay in the local network of the ioBroker host.
 * - scan: a TCP connection to every address of a subnet on the scheduler port, asking for the firmware
 *   (CMD_READ_FIRMWARE_VERSION, 0x50). Works across routers, for stations without CMD_BROADCAST, too.
 */

const dgram = require('node:dgram');
const net = require('node:net');
const os = require('node:os');

const BROADCAST_PORT = 46000;
const DEFAULT_STATION_PORT = 45000;

const CMD_BROADCAST = 0x12;
const CMD_READ_FIRMWARE = 0x50;
/**
 * CMD_BROADCAST with a 1 byte and with a 2 byte size field. EasyWeather V1.7.6 answers only the second one,
 * the GW1000 API documentation describes the first one. Both are sent, answers are merged by MAC address.
 */
const BROADCAST_REQUESTS = [
    Buffer.from([0xff, 0xff, CMD_BROADCAST, 0x03, 0x15]),
    Buffer.from([0xff, 0xff, CMD_BROADCAST, 0x00, 0x04, 0x16]),
];
const FIRMWARE_REQUEST = Buffer.from([0xff, 0xff, CMD_READ_FIRMWARE, 0x03, 0x53]);

/** Most addresses one search scans, a /22 */
const MAX_SCAN_HOSTS = 1024;
const SCAN_CONCURRENCY = 128;
const SCAN_TIMEOUT_MS = 1500;
const BROADCAST_TIMEOUT_MS = 3000;
const DETAILS_TIMEOUT_MS = 1000;

/**
 * @typedef {object} Station
 * @property {string} ip IPv4 address
 * @property {number} port TCP port of the LAN API
 * @property {string} [mac] MAC address (broadcast only)
 * @property {string} [name] name the station reports, e.g. its access point name and firmware (broadcast only)
 * @property {string} [firmware] firmware version (scan)
 * @property {string} method how it was found: 'broadcast', 'scan' or 'broadcast, scan'
 */

/**
 * @param {Buffer} buf packet
 * @param {number} start first byte of the sum
 * @param {number} end byte after the last one of the sum
 * @returns {number} sum of the bytes modulo 256
 */
function checksum(buf, start, end) {
    let sum = 0;
    for (let i = start; i < end; i++) {
        sum = (sum + buf[i]) & 0xff;
    }
    return sum;
}

/**
 * Parses the answer to CMD_BROADCAST:
 * FF FF 12 | size (2 bytes) | MAC (6) | IP (4) | port (2) | name length (1) | name | checksum.
 * The size counts from the command byte to the checksum.
 *
 * @param {Buffer} msg UDP packet
 * @returns {{ ip: string, port: number, mac: string, name: string } | null} station or null if no valid answer
 */
function parseBroadcastResponse(msg) {
    if (!Buffer.isBuffer(msg) || msg.length < 19 || msg[0] !== 0xff || msg[1] !== 0xff || msg[2] !== CMD_BROADCAST) {
        return null;
    }
    const size = msg.readUInt16BE(3);
    const end = size + 2; // index of the byte after the checksum
    if (size < 17 || end > msg.length) {
        return null;
    }
    if (checksum(msg, 2, end - 1) !== msg[end - 1]) {
        return null;
    }
    const mac = [...msg.subarray(5, 11)].map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
    const ip = [...msg.subarray(11, 15)].join('.');
    const port = msg.readUInt16BE(15);
    const nameLength = Math.min(msg[17], end - 1 - 18);
    const name = msg.subarray(18, 18 + nameLength).toString('utf8');
    return { ip, port, mac, name };
}

/**
 * Parses the answer to CMD_READ_FIRMWARE_VERSION: FF FF 50 | size | length | firmware | checksum.
 *
 * @param {Buffer} data received bytes
 * @returns {string | null | undefined} firmware, undefined if more bytes are needed, null if no valid answer
 */
function parseFirmwareResponse(data) {
    if (data.length < 5) {
        return data.length >= 3 && (data[0] !== 0xff || data[1] !== 0xff || data[2] !== CMD_READ_FIRMWARE)
            ? null
            : undefined;
    }
    if (data[0] !== 0xff || data[1] !== 0xff || data[2] !== CMD_READ_FIRMWARE) {
        return null;
    }
    const length = data[4];
    if (data.length < 5 + length) {
        return undefined;
    }
    // the checksum is not checked: some stations send it in a later TCP segment
    return data.subarray(5, 5 + length).toString('latin1');
}

/**
 * @param {string} ip dotted IPv4 address
 * @returns {number | null} address as unsigned 32 bit number
 */
function ipToInt(ip) {
    const parts = String(ip).trim().split('.');
    if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)) {
        return null;
    }
    return parts.reduce((acc, p) => acc * 256 + Number(p), 0);
}

/**
 * @param {number} n address as unsigned 32 bit number
 * @returns {string} dotted IPv4 address
 */
function intToIp(n) {
    return [24, 16, 8, 0].map(shift => Math.floor(n / 2 ** shift) % 256).join('.');
}

/**
 * Turns the subnet input of the admin into the addresses to scan.
 * Accepts CIDR ranges and single addresses, separated by commas, spaces or semicolons.
 *
 * @param {unknown} input e.g. "192.168.1.0/24, 10.0.0.5"
 * @returns {{ hosts: string[], broadcasts: string[] }} addresses to scan and directed broadcast addresses
 * @throws {Error} on invalid input or more than MAX_SCAN_HOSTS addresses
 */
function parseSubnets(input) {
    const hosts = new Set();
    const broadcasts = new Set();
    const entries = String(input ?? '')
        .split(/[\s,;]+/)
        .filter(Boolean);
    for (const entry of entries) {
        const [ipPart, prefixPart, extra] = entry.split('/');
        const ip = ipToInt(ipPart);
        const prefix = prefixPart === undefined ? 32 : /^\d{1,2}$/.test(prefixPart) ? Number(prefixPart) : NaN;
        if (ip === null || extra !== undefined || !(prefix >= 0 && prefix <= 32)) {
            throw new Error(`Invalid subnet: ${entry}`);
        }
        const size = 2 ** (32 - prefix);
        if (size > MAX_SCAN_HOSTS) {
            throw new Error(`Subnet too large: ${entry} (at most /22)`);
        }
        const network = Math.floor(ip / size) * size;
        if (size <= 2) {
            // /31 and /32 have no network or broadcast address
            for (let i = 0; i < size; i++) {
                hosts.add(intToIp(network + i));
            }
        } else {
            for (let i = 1; i < size - 1; i++) {
                hosts.add(intToIp(network + i));
            }
            broadcasts.add(intToIp(network + size - 1));
        }
        if (hosts.size > MAX_SCAN_HOSTS) {
            throw new Error(`Too many addresses to scan (at most ${MAX_SCAN_HOSTS})`);
        }
    }
    return { hosts: [...hosts], broadcasts: [...broadcasts] };
}

/**
 * The IPv4 networks of the ioBroker host as CIDR, without loopback and networks larger than /22.
 *
 * @param {ReturnType<typeof os.networkInterfaces>} [interfaces] for tests
 * @returns {string[]} e.g. ["192.168.1.0/24"]
 */
function localSubnets(interfaces = os.networkInterfaces()) {
    const result = new Set();
    for (const addresses of Object.values(interfaces)) {
        for (const a of addresses ?? []) {
            if (a.family !== 'IPv4' || a.internal || !a.cidr) {
                continue;
            }
            const prefix = Number(a.cidr.split('/')[1]);
            if (prefix >= 22 && prefix <= 30) {
                const size = 2 ** (32 - prefix);
                const network = Math.floor(/** @type {number} */ (ipToInt(a.address)) / size) * size;
                result.add(`${intToIp(network)}/${prefix}`);
            }
        }
    }
    return [...result];
}

/**
 * Sends CMD_BROADCAST and collects the answers.
 *
 * @param {object} [options] options
 * @param {string[]} [options.targets] broadcast (or unicast) addresses, default 255.255.255.255
 * @param {number} [options.port] UDP port of the stations, default 46000
 * @param {number} [options.timeoutMs] how long to wait for answers
 * @param {(msg: string) => void} [options.log] debug log
 * @returns {Promise<Array<{ ip: string, port: number, mac: string, name: string }>>} answering stations
 */
function broadcast({
    targets = ['255.255.255.255'],
    port = BROADCAST_PORT,
    timeoutMs = BROADCAST_TIMEOUT_MS,
    log,
} = {}) {
    return new Promise(resolve => {
        /** @type {Map<string, { ip: string, port: number, mac: string, name: string }>} */
        const found = new Map();
        const socket = dgram.createSocket('udp4');
        let done = false;
        const finish = () => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                socket.close();
                resolve([...found.values()]);
            }
        };
        const timer = setTimeout(finish, timeoutMs);

        socket.on('message', (msg, rinfo) => {
            log?.(`Discovery: UDP answer from ${rinfo.address}:${rinfo.port}: ${msg.toString('hex')}`);
            const station = parseBroadcastResponse(msg);
            if (station) {
                found.set(station.mac, station);
            }
        });
        socket.on('error', err => {
            log?.(`Discovery: broadcast failed: ${err.message}`);
            finish();
        });
        socket.bind(0, () => {
            socket.setBroadcast(true);
            for (const target of targets) {
                for (const request of BROADCAST_REQUESTS) {
                    socket.send(request, port, target, err => {
                        if (err) {
                            log?.(`Discovery: broadcast to ${target} failed: ${err.message}`);
                        }
                    });
                }
            }
        });
    });
}

/**
 * Asks one address for the firmware.
 *
 * @param {string} ip address
 * @param {number} port TCP port
 * @param {number} timeoutMs timeout for connection and answer
 * @returns {Promise<string | null>} firmware or null if no station answered
 */
function probe(ip, port, timeoutMs) {
    return new Promise(resolve => {
        let data = Buffer.alloc(0);
        let done = false;
        const socket = net.connect({ host: ip, port });
        /** @param {string | null} result firmware */
        const finish = result => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                socket.destroy();
                resolve(result);
            }
        };
        // a hard limit: setTimeout of the socket only counts idle time
        const timer = setTimeout(() => finish(null), timeoutMs);
        socket.on('connect', () => socket.write(FIRMWARE_REQUEST));
        socket.on('data', chunk => {
            data = Buffer.concat([data, chunk]);
            const firmware = parseFirmwareResponse(data);
            if (firmware !== undefined || data.length > 512) {
                finish(firmware ?? null);
            }
        });
        socket.on('error', () => finish(null));
        socket.on('close', () => finish(null));
    });
}

/**
 * Scans addresses for stations on a TCP port.
 *
 * @param {string[]} hosts addresses
 * @param {object} [options] options
 * @param {number} [options.port] TCP port, default 45000
 * @param {number} [options.timeoutMs] timeout per address
 * @param {number} [options.concurrency] parallel connections
 * @returns {Promise<Array<{ ip: string, port: number, firmware: string }>>} answering stations, sorted by address
 */
async function scan(
    hosts,
    { port = DEFAULT_STATION_PORT, timeoutMs = SCAN_TIMEOUT_MS, concurrency = SCAN_CONCURRENCY } = {},
) {
    /** @type {Array<{ ip: string, port: number, firmware: string }>} */
    const found = [];
    let next = 0;
    const worker = async () => {
        while (next < hosts.length) {
            const ip = hosts[next++];
            const firmware = await probe(ip, port, timeoutMs);
            if (firmware !== null) {
                found.push({ ip, port, firmware });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, hosts.length) }, worker));
    return found.sort((a, b) => /** @type {number} */ (ipToInt(a.ip)) - /** @type {number} */ (ipToInt(b.ip)));
}

/**
 * Broadcast and scan together. Without subnet, the networks of the ioBroker host are scanned.
 *
 * @param {object} [options] options
 * @param {string} [options.subnet] subnets to scan, see parseSubnets
 * @param {number} [options.port] TCP port of the stations
 * @param {(msg: string) => void} [options.log] debug log
 * @param {object} [overrides] for tests
 * @param {string[]} [overrides.broadcastTargets] instead of the computed broadcast addresses
 * @param {number} [overrides.broadcastPort] instead of 46000
 * @param {number} [overrides.broadcastTimeoutMs] instead of 3 s
 * @param {number} [overrides.scanTimeoutMs] instead of 1.5 s
 * @returns {Promise<Station[]>} found stations, sorted by address
 */
async function discover({ subnet, port, log } = {}, overrides = {}) {
    const stationPort = Number(port) > 0 && Number(port) < 65536 ? Number(port) : DEFAULT_STATION_PORT;
    const subnets = String(subnet ?? '').trim() || localSubnets().join(',');
    const { hosts, broadcasts } = parseSubnets(subnets);
    log?.(
        `Discovery: broadcast and scan of ${subnets || 'no subnet'} (${hosts.length} addresses) on port ${stationPort}`,
    );

    const [broadcastFound, scanFound] = await Promise.all([
        broadcast({
            targets: overrides.broadcastTargets ?? ['255.255.255.255', ...broadcasts],
            port: overrides.broadcastPort,
            timeoutMs: overrides.broadcastTimeoutMs,
            log,
        }),
        scan(hosts, { port: stationPort, timeoutMs: overrides.scanTimeoutMs }),
    ]);

    /** @type {Map<string, Station>} */
    const stations = new Map();
    for (const s of broadcastFound) {
        stations.set(s.ip, { ...s, method: 'broadcast' });
    }
    // stations that answered the broadcast outside the scanned addresses: ask for the firmware, too
    const scanned = new Set(hosts);
    const extra = await scan(
        broadcastFound.filter(s => !scanned.has(s.ip)).map(s => s.ip),
        { port: stationPort, timeoutMs: overrides.scanTimeoutMs },
    );
    for (const s of [...scanFound, ...extra]) {
        const known = stations.get(s.ip);
        stations.set(
            s.ip,
            known ? { ...known, firmware: s.firmware, method: 'broadcast, scan' } : { ...s, method: 'scan' },
        );
    }
    // stations found by scan only (e.g. behind a router): ask them directly for MAC address and name
    const withoutMac = [...stations.values()].filter(s => !s.mac).map(s => s.ip);
    if (withoutMac.length) {
        const details = await broadcast({
            targets: withoutMac,
            port: overrides.broadcastPort,
            timeoutMs: overrides.broadcastTimeoutMs ?? DETAILS_TIMEOUT_MS,
            log,
        });
        for (const d of details) {
            const known = stations.get(d.ip);
            if (known && !known.mac) {
                stations.set(d.ip, { ...known, mac: d.mac, name: d.name });
            }
        }
    }
    return [...stations.values()].sort(
        (a, b) => /** @type {number} */ (ipToInt(a.ip)) - /** @type {number} */ (ipToInt(b.ip)),
    );
}

module.exports = {
    BROADCAST_PORT,
    MAX_SCAN_HOSTS,
    parseBroadcastResponse,
    parseFirmwareResponse,
    parseSubnets,
    localSubnets,
    broadcast,
    scan,
    discover,
};
