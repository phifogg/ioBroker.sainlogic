'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');
const dgram = require('node:dgram');
const net = require('node:net');

const {
    parseBroadcastResponse,
    parseFirmwareResponse,
    parseSubnets,
    localSubnets,
    broadcast,
    scan,
    discover,
} = require('./lib/discovery');

/** Answer of the station at 192.168.3.126 to CMD_READ_FIRMWARE_VERSION, recorded on 2026-12-24 */
const FIRMWARE_ANSWER = Buffer.from('ffff501511456173795765617468657256312e372e36', 'hex');

/** Answer of the same station to CMD_BROADCAST, recorded on 2026-12-24 */
const BROADCAST_ANSWER = Buffer.from(
    'ffff12002cbcddc2a8a56cc0a8037eafc81b45617379576561746865722d57494649413536432056312e372e36ea',
    'hex',
);

/**
 * Builds an answer to CMD_BROADCAST like the GW1000 API documentation describes it.
 *
 * @param {object} [options] fields
 * @param {number[]} [options.mac] MAC address
 * @param {number[]} [options.ip] IPv4 address
 * @param {number} [options.port] TCP port
 * @param {string} [options.name] name of the station
 * @returns {Buffer} packet
 */
function broadcastAnswer({
    mac = [0x48, 0x3f, 0xda, 0x01, 0x02, 0x03],
    ip = [192, 168, 3, 126],
    port = 45000,
    name = 'Home',
} = {}) {
    const nameBytes = Buffer.from(name);
    const size = 17 + nameBytes.length;
    const body = Buffer.concat([
        Buffer.from([0x12, size >> 8, size & 0xff]),
        Buffer.from(mac),
        Buffer.from(ip),
        Buffer.from([port >> 8, port & 0xff, nameBytes.length]),
        nameBytes,
    ]);
    const sum = [...body].reduce((a, b) => (a + b) & 0xff, 0);
    return Buffer.concat([Buffer.from([0xff, 0xff]), body, Buffer.from([sum])]);
}

/**
 * TCP server on 127.0.0.1 that answers like a station.
 *
 * @param {(socket: net.Socket, data: Buffer) => void} onData reaction to a request
 * @returns {Promise<{ server: net.Server, port: number }>} server and its port
 */
function fakeStation(onData) {
    return new Promise(resolve => {
        const server = net.createServer(socket => socket.on('data', data => onData(socket, data)));
        server.listen(0, '127.0.0.1', () =>
            resolve({ server, port: /** @type {net.AddressInfo} */ (server.address()).port }),
        );
    });
}

/**
 * UDP socket on 127.0.0.1 that answers the broadcast request.
 *
 * @param {Buffer[]} answers packets to send back
 * @returns {Promise<{ socket: dgram.Socket, port: number }>} socket and its port
 */
function fakeUdpStation(answers) {
    return new Promise(resolve => {
        const socket = dgram.createSocket('udp4');
        socket.on('message', (msg, rinfo) => {
            // like EasyWeather V1.7.6: only the request with a 2 byte size field is answered
            if (msg.equals(Buffer.from([0xff, 0xff, 0x12, 0x00, 0x04, 0x16]))) {
                for (const answer of answers) {
                    socket.send(answer, rinfo.port, rinfo.address);
                }
            }
        });
        socket.bind(0, '127.0.0.1', () => resolve({ socket, port: socket.address().port }));
    });
}

describe('discovery', () => {
    describe('parseBroadcastResponse', () => {
        it('reads MAC, IP, port and SSID', () => {
            expect(parseBroadcastResponse(broadcastAnswer())).to.deep.equal({
                ip: '192.168.3.126',
                port: 45000,
                mac: '48:3F:DA:01:02:03',
                name: 'Home',
            });
        });

        it('reads the answer of a real station', () => {
            expect(parseBroadcastResponse(BROADCAST_ANSWER)).to.deep.equal({
                ip: '192.168.3.126',
                port: 45000,
                mac: 'BC:DD:C2:A8:A5:6C',
                name: 'EasyWeather-WIFIA56C V1.7.6',
            });
        });

        it('rejects wrong checksums, other commands and short packets', () => {
            const wrongChecksum = broadcastAnswer();
            wrongChecksum[wrongChecksum.length - 1] ^= 0xff;
            expect(parseBroadcastResponse(wrongChecksum)).to.equal(null);
            const otherCommand = broadcastAnswer();
            otherCommand[2] = 0x50;
            expect(parseBroadcastResponse(otherCommand)).to.equal(null);
            expect(parseBroadcastResponse(broadcastAnswer().subarray(0, 18))).to.equal(null);
            expect(parseBroadcastResponse(Buffer.from([0xff, 0xff, 0x12, 0x03, 0x15]))).to.equal(null);
        });

        it('accepts trailing bytes after the checksum', () => {
            const packet = Buffer.concat([broadcastAnswer({ name: '' }), Buffer.from([0, 0])]);
            expect(parseBroadcastResponse(packet)?.name).to.equal('');
        });
    });

    describe('parseFirmwareResponse', () => {
        it('reads the firmware of a real station, also without checksum', () => {
            expect(parseFirmwareResponse(FIRMWARE_ANSWER)).to.equal('EasyWeatherV1.7.6');
        });

        it('waits for more bytes and rejects other answers', () => {
            expect(parseFirmwareResponse(FIRMWARE_ANSWER.subarray(0, 10))).to.equal(undefined);
            expect(parseFirmwareResponse(Buffer.from([0xff, 0xff]))).to.equal(undefined);
            expect(parseFirmwareResponse(Buffer.from('HTTP/1.1 400'))).to.equal(null);
            expect(parseFirmwareResponse(Buffer.from([0xff, 0xff, 0x0b, 0x00, 0x06]))).to.equal(null);
        });
    });

    describe('parseSubnets', () => {
        it('expands CIDR ranges without network and broadcast address', () => {
            const { hosts, broadcasts } = parseSubnets('192.168.3.126/24');
            expect(hosts).to.have.length(254);
            expect(hosts[0]).to.equal('192.168.3.1');
            expect(hosts.at(-1)).to.equal('192.168.3.254');
            expect(broadcasts).to.deep.equal(['192.168.3.255']);
        });

        it('accepts single addresses and lists', () => {
            expect(parseSubnets('10.0.0.5, 10.0.0.6;10.0.0.5 10.0.0.8/31')).to.deep.equal({
                hosts: ['10.0.0.5', '10.0.0.6', '10.0.0.8', '10.0.0.9'],
                broadcasts: [],
            });
            expect(parseSubnets('  ')).to.deep.equal({ hosts: [], broadcasts: [] });
        });

        it('rejects invalid input and too large ranges', () => {
            for (const input of [
                '192.168.3',
                '192.168.3.256',
                '192.168.3.0/33',
                '192.168.3.0/a',
                'host.lan',
                '1.2.3.4/24/1',
            ]) {
                expect(() => parseSubnets(input), input).to.throw(/Invalid subnet/);
            }
            expect(() => parseSubnets('10.0.0.0/21')).to.throw(/too large/);
            expect(parseSubnets('10.0.0.0/22').hosts).to.have.length(1022);
            expect(() => parseSubnets('10.0.0.0/22, 10.0.4.0/24')).to.throw(/Too many/);
        });
    });

    describe('localSubnets', () => {
        it('lists the IPv4 networks of the host without loopback and too large networks', () => {
            expect(
                localSubnets({
                    lo: [
                        {
                            address: '127.0.0.1',
                            netmask: '255.0.0.0',
                            family: 'IPv4',
                            mac: '',
                            internal: true,
                            cidr: '127.0.0.1/8',
                        },
                    ],
                    eth0: [
                        {
                            address: '192.168.3.10',
                            netmask: '255.255.255.0',
                            family: 'IPv4',
                            mac: '',
                            internal: false,
                            cidr: '192.168.3.10/24',
                        },
                        {
                            address: 'fe80::1',
                            netmask: 'ffff:ffff:ffff:ffff::',
                            family: 'IPv6',
                            mac: '',
                            internal: false,
                            cidr: 'fe80::1/64',
                            scopeid: 2,
                        },
                    ],
                    docker0: [
                        {
                            address: '172.17.0.1',
                            netmask: '255.255.0.0',
                            family: 'IPv4',
                            mac: '',
                            internal: false,
                            cidr: '172.17.0.1/16',
                        },
                    ],
                    eth1: [
                        {
                            address: '10.1.6.3',
                            netmask: '255.255.252.0',
                            family: 'IPv4',
                            mac: '',
                            internal: false,
                            cidr: '10.1.6.3/22',
                        },
                    ],
                }),
            ).to.deep.equal(['192.168.3.0/24', '10.1.4.0/22']);
        });
    });

    describe('scan', () => {
        /** @type {net.Server[]} */
        const servers = [];
        afterEach(() => servers.splice(0).forEach(s => s.close()));

        it('finds a station that answers the firmware request, also in two TCP segments', async () => {
            const { server, port } = await fakeStation((socket, data) => {
                expect([...data]).to.deep.equal([0xff, 0xff, 0x50, 0x03, 0x53]);
                socket.write(FIRMWARE_ANSWER.subarray(0, 8));
                setTimeout(() => socket.write(FIRMWARE_ANSWER.subarray(8)), 20);
            });
            servers.push(server);
            expect(await scan(['127.0.0.1'], { port, timeoutMs: 1000 })).to.deep.equal([
                { ip: '127.0.0.1', port, firmware: 'EasyWeatherV1.7.6' },
            ]);
        });

        it('ignores other services, silent ports and closed ports', async () => {
            const http = await fakeStation(socket => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
            const silent = await fakeStation(() => {});
            servers.push(http.server, silent.server);
            const closedPort = await new Promise(resolve => {
                const s = net.createServer().listen(0, '127.0.0.1', () => {
                    const { port } = /** @type {net.AddressInfo} */ (s.address());
                    s.close(() => resolve(port));
                });
            });
            for (const port of [http.port, silent.port, closedPort]) {
                expect(await scan(['127.0.0.1'], { port, timeoutMs: 200 }), String(port)).to.deep.equal([]);
            }
        });
    });

    describe('broadcast', () => {
        it('collects valid answers once per MAC address', async () => {
            const { socket, port } = await fakeUdpStation([
                broadcastAnswer(),
                broadcastAnswer(),
                broadcastAnswer({ mac: [1, 2, 3, 4, 5, 6], ip: [192, 168, 3, 127] }),
                Buffer.from('garbage'),
            ]);
            try {
                const found = await broadcast({ targets: ['127.0.0.1'], port, timeoutMs: 200 });
                expect(found.map(s => s.ip)).to.deep.equal(['192.168.3.126', '192.168.3.127']);
            } finally {
                socket.close();
            }
        });
    });

    describe('discover', () => {
        it('merges broadcast and scan results by address', async () => {
            const tcp = await fakeStation(socket => socket.write(FIRMWARE_ANSWER));
            const udp = await fakeUdpStation([broadcastAnswer({ ip: [127, 0, 0, 1], port: tcp.port })]);
            try {
                const found = await discover(
                    { subnet: '127.0.0.1', port: tcp.port },
                    {
                        broadcastTargets: ['127.0.0.1'],
                        broadcastPort: udp.port,
                        broadcastTimeoutMs: 200,
                        scanTimeoutMs: 500,
                    },
                );
                expect(found).to.deep.equal([
                    {
                        ip: '127.0.0.1',
                        port: tcp.port,
                        mac: '48:3F:DA:01:02:03',
                        name: 'Home',
                        firmware: 'EasyWeatherV1.7.6',
                        method: 'broadcast, scan',
                    },
                ]);
            } finally {
                tcp.server.close();
                udp.socket.close();
            }
        });

        it('asks stations found by broadcast outside the subnet for the firmware', async () => {
            const tcp = await fakeStation(socket => socket.write(FIRMWARE_ANSWER));
            const udp = await fakeUdpStation([broadcastAnswer({ ip: [127, 0, 0, 1], port: tcp.port })]);
            try {
                const found = await discover(
                    { subnet: '127.0.0.2', port: tcp.port },
                    {
                        broadcastTargets: ['127.0.0.1'],
                        broadcastPort: udp.port,
                        broadcastTimeoutMs: 200,
                        scanTimeoutMs: 300,
                    },
                );
                expect(found.map(s => [s.ip, s.firmware, s.method])).to.deep.equal([
                    ['127.0.0.1', 'EasyWeatherV1.7.6', 'broadcast, scan'],
                ]);
            } finally {
                tcp.server.close();
                udp.socket.close();
            }
        });

        it('asks stations found by scan only directly for MAC address and name', async () => {
            const tcp = await fakeStation(socket => socket.write(FIRMWARE_ANSWER));
            // the broadcast does not reach the station, the direct request to 127.0.0.1 does
            const udp = await fakeUdpStation([
                broadcastAnswer({ ip: [127, 0, 0, 1], port: tcp.port, name: 'Station' }),
            ]);
            try {
                const found = await discover(
                    { subnet: '127.0.0.1', port: tcp.port },
                    { broadcastTargets: [], broadcastPort: udp.port, broadcastTimeoutMs: 200, scanTimeoutMs: 500 },
                );
                expect(found).to.deep.equal([
                    {
                        ip: '127.0.0.1',
                        port: tcp.port,
                        firmware: 'EasyWeatherV1.7.6',
                        method: 'scan',
                        mac: '48:3F:DA:01:02:03',
                        name: 'Station',
                    },
                ]);
            } finally {
                tcp.server.close();
                udp.socket.close();
            }
        });
    });

    describe('adapter message discoverStations', () => {
        /**
         * @param {Array<object>} stations result of discover
         */
        function createAdapter(stations) {
            class MockAdapter {
                constructor(options) {
                    this.config = {};
                    this.log = { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
                    Object.assign(this, options);
                }
                on() {}
            }
            const discoverStub = sinon.stub().resolves(stations);
            const create = proxyquire.noCallThru().load('./main', {
                '@iobroker/adapter-core': { Adapter: MockAdapter },
                './lib/discovery': { discover: discoverStub },
            });
            const adapter = create({ name: 'sainlogic' });
            adapter.sendTo = sinon.stub();
            return { adapter, discoverStub };
        }

        /**
         * @param {any} adapter adapter instance
         * @param {object} message message of the admin
         */
        async function send(adapter, message) {
            await adapter.onMessage({
                command: 'discoverStations',
                message,
                from: 'system.adapter.admin.0',
                callback: { id: 1 },
            });
            return adapter.sendTo.firstCall.args[2];
        }

        const stations = [
            { ip: '192.168.3.20', port: 45000, firmware: 'GW1000_V1.7.0', method: 'scan' },
            {
                ip: '192.168.3.126',
                port: 45000,
                firmware: 'EasyWeatherV1.7.6',
                mac: 'AA',
                name: 'Home',
                method: 'broadcast, scan',
            },
        ];

        it('lists all stations for the dialog', async () => {
            const { adapter, discoverStub } = createAdapter(stations);
            const response = await send(adapter, { subnet: '192.168.3.0/24', port: 45000 });
            expect(discoverStub.firstCall.args[0]).to.include({ subnet: '192.168.3.0/24', port: 45000 });
            expect(response).to.deep.equal({
                stations: [
                    { ip: '192.168.3.20', port: 45000, firmware: 'GW1000_V1.7.0', mac: '', name: '', method: 'scan' },
                    {
                        ip: '192.168.3.126',
                        port: 45000,
                        firmware: 'EasyWeatherV1.7.6',
                        mac: 'AA',
                        name: 'Home',
                        method: 'broadcast, scan',
                    },
                ],
            });
        });

        it('answers getLocalSubnets with the networks of the host', async () => {
            const localSubnets = sinon.stub().returns(['192.168.5.0/24']);
            class MockAdapter {
                constructor(options) {
                    this.config = {};
                    this.log = { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
                    Object.assign(this, options);
                }
                on() {}
            }
            const create = proxyquire.noCallThru().load('./main', {
                '@iobroker/adapter-core': { Adapter: MockAdapter },
                './lib/discovery': { discover: sinon.stub(), localSubnets },
            });
            const adapter = create({ name: 'sainlogic' });
            adapter.sendTo = sinon.stub();
            await adapter.onMessage({
                command: 'getLocalSubnets',
                message: {},
                from: 'system.adapter.admin.0',
                callback: { id: 1 },
            });
            expect(adapter.sendTo.firstCall.args[2]).to.deep.equal({ subnets: ['192.168.5.0/24'] });
        });

        it('ignores a subnet that is no text', async () => {
            const { adapter, discoverStub } = createAdapter(stations);
            await send(adapter, { subnet: ['10.0.0.1'], port: '45000' });
            expect(discoverStub.firstCall.args[0]).to.include({ subnet: '', port: 45000 });
        });

        it('answers with an error if nothing was found', async () => {
            const { adapter } = createAdapter([]);
            expect(await send(adapter, { subnet: '' })).to.deep.equal({ error: 'noStationFound' });
        });
    });

    describe('admin', () => {
        /** @type {Record<string, any>} */
        const items = require('./admin/jsonConfig.json').items.scheduler.items;
        const ioPackage = require('./io-package.json');
        const fs = require('node:fs');

        it('has a native default for the subnet and no stored result list', () => {
            expect(ioPackage.native.discover_subnet).to.equal('');
            expect(ioPackage.native).to.not.have.property('discovered_stations');
            expect(items).to.not.have.property('discovered_stations');
            // the subnet is entered in the dialog of the component
            expect(items).to.not.have.property('discover_subnet');
        });

        it('shows the search as custom component that sends the subnet and port of the form', () => {
            expect(items.stationSearch).to.include({
                type: 'custom',
                name: 'ConfigCustomSainlogicSet/Components/StationSearch',
            });
            const source = fs.readFileSync('./src-admin/src/StationSearch.tsx', 'utf8');
            expect(source).to.include("'discoverStations'");
            expect(source).to.include("'noStationFound'");
            expect(source).to.include("'getLocalSubnets'");
            expect(fs.readFileSync('./src-admin/src/Components.tsx', 'utf8')).to.match(/\bStationSearch\b/);
        });
    });
});
