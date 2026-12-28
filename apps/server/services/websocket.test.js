const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const WebSocket = require('ws');
const websocket = require('./websocket');

async function startServer(t) {
    const server = http.createServer();
    websocket.initialize(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    return server.address().port;
}

function waitForEvent(emitter, event) {
    return new Promise((resolve, reject) => {
        emitter.once(event, resolve);
        emitter.once('error', reject);
    });
}

async function assertBroadcastArrives(port) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/wsLog`);
    await waitForEvent(ws, 'open');
    const message = waitForEvent(ws, 'message');
    websocket.broadcast({ hello: 'world' });
    assert.deepEqual(JSON.parse(await message), { hello: 'world' });
    ws.close();
    await waitForEvent(ws, 'close');
}

test('broadcast reaches a client connected to /wsLog', async t => {
    await assertBroadcastArrives(await startServer(t));
});

test('a query string on /wsLog is accepted', async t => {
    const port = await startServer(t);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/wsLog?since=1`);
    await waitForEvent(ws, 'open');
    ws.close();
    await waitForEvent(ws, 'close');
});

test('a connection to any other path is refused', async t => {
    const port = await startServer(t);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/other`);
    await assert.rejects(waitForEvent(ws, 'open'));
});

test('a protocol error closes that client and the server keeps serving', async t => {
    const port = await startServer(t);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/wsLog`);
    await waitForEvent(ws, 'open');
    const closed = waitForEvent(ws, 'close');
    ws._socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]));
    assert.equal(await closed, 1002);

    await assertBroadcastArrives(port);
});

test('an unparseable upgrade address is refused and the server keeps serving', async t => {
    const port = await startServer(t);
    const socket = net.connect(port, '127.0.0.1');
    const closed = waitForEvent(socket, 'close');
    socket.resume();
    socket.write(
        'GET // HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
    );
    await closed;

    await assertBroadcastArrives(port);
});
