const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const WebSocket = require('ws');
const { createSessionStore } = require('./lib/session-store');
const { createSessionSockets } = require('./session-sockets');

function listen(server) {
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

function waitForOpen(ws) {
    return new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
    });
}

function waitForMessage(ws) {
    return new Promise(resolve => {
        ws.once('message', data => resolve(JSON.parse(data.toString())));
    });
}

test('broadcast delivers a JSON message to a socket connected on a known session', async() => {
    const sessionStore = createSessionStore();
    const { id: sessionId } = sessionStore.createSession();
    const { attach, broadcast } = createSessionSockets({ sessionStore });
    const server = http.createServer();
    attach(server);
    const port = await listen(server);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/s/${sessionId}/logs`);
    await waitForOpen(ws);
    const received = waitForMessage(ws);

    broadcast(sessionId, { id: '1', direction: 'incoming', method: 'GET' });

    assert.deepEqual(await received, {
        id: '1',
        direction: 'incoming',
        method: 'GET'
    });

    ws.close();
    server.close();
});

test('a connection for an unknown session id is refused', async() => {
    const sessionStore = createSessionStore();
    const { attach } = createSessionSockets({ sessionStore });
    const server = http.createServer();
    attach(server);
    const port = await listen(server);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/s/unknown-id/logs`);
    const outcome = await new Promise(resolve => {
        ws.once('error', () => resolve('refused'));
        ws.once('open', () => resolve('opened'));
    });

    assert.equal(outcome, 'refused');

    server.close();
});

function waitForClose(ws) {
    return new Promise(resolve => ws.once('close', resolve));
}

async function waitUntil(predicate, timeoutMs = 2000) {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error('waitUntil timed out');
        }
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

test('a closed socket is removed from the session\'s socket set', async() => {
    const sessionStore = createSessionStore();
    const { id: sessionId, session } = sessionStore.createSession();
    const { attach } = createSessionSockets({ sessionStore });
    const server = http.createServer();
    attach(server);
    const port = await listen(server);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/s/${sessionId}/logs`);
    await waitForOpen(ws);
    assert.equal(session.sockets.size, 1);

    ws.close();
    await waitForClose(ws);
    // The server-side 'close' handler fires from the same close handshake,
    // but not necessarily by the time the client's own 'close' event does.
    await waitUntil(() => session.sockets.size === 0);

    assert.equal(session.sockets.size, 0);

    server.close();
});

test('sweeping does not evict or close a session with a live socket connection', async() => {
    let currentTime = 1000;
    const sessionStore = createSessionStore({ now: () => currentTime });
    const { id: sessionId } = sessionStore.createSession();
    const { attach } = createSessionSockets({ sessionStore });
    const server = http.createServer();
    attach(server);
    const port = await listen(server);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/s/${sessionId}/logs`);
    await waitForOpen(ws);
    let closed = false;
    ws.once('close', () => { closed = true; });

    // Someone leaving a tab open overnight watching an external feed: no
    // outgoing action for way past the GC threshold, but the socket is
    // still connected — sweeping must leave both the session and the
    // connection alone.
    currentTime = 1000 + 86400001;
    const evicted = sessionStore.sweep(86400000);

    await new Promise(resolve => setTimeout(resolve, 50));

    assert.equal(evicted, 0);
    assert.equal(closed, false);
    assert.ok(sessionStore.get(sessionId));

    ws.close();
    server.close();
});

test('connecting does not replay any prior history — only live broadcasts after connecting arrive', async() => {
    const sessionStore = createSessionStore();
    const { id: sessionId } = sessionStore.createSession();
    const { attach, broadcast } = createSessionSockets({ sessionStore });
    // A broadcast before any socket connects has nowhere to go — logs are
    // never stored server-side, so there's nothing to replay later.
    broadcast(sessionId, { id: 'before-connect', method: 'GET' });

    const server = http.createServer();
    attach(server);
    const port = await listen(server);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/s/${sessionId}/logs`);
    const received = [];
    ws.on('message', data => received.push(JSON.parse(data.toString())));
    await waitForOpen(ws);

    broadcast(sessionId, { id: 'after-connect', method: 'POST' });
    await waitUntil(() => received.length === 1);

    assert.deepEqual(received.map(e => e.id), ['after-connect']);

    ws.close();
    server.close();
});

test('a protocol error closes that client and later connections still work', async() => {
    const sessionStore = createSessionStore();
    const { id: sessionId, session } = sessionStore.createSession();
    const { attach } = createSessionSockets({ sessionStore });
    const server = http.createServer();
    attach(server);
    const port = await listen(server);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/s/${sessionId}/logs`);
    await waitForOpen(ws);
    const closed = waitForClose(ws);
    ws._socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]));
    assert.equal(await closed, 1002);
    await waitUntil(() => session.sockets.size === 0);

    const next = new WebSocket(`ws://127.0.0.1:${port}/s/${sessionId}/logs`);
    await waitForOpen(next);

    next.close();
    server.close();
});

test('an unparseable upgrade address is refused and later connections still work', async() => {
    const sessionStore = createSessionStore();
    const { id: sessionId } = sessionStore.createSession();
    const { attach } = createSessionSockets({ sessionStore });
    const server = http.createServer();
    attach(server);
    const port = await listen(server);

    const socket = net.connect(port, '127.0.0.1');
    const closed = waitForClose(socket);
    socket.resume();
    socket.write(
        'GET // HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
    );
    await closed;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/s/${sessionId}/logs`);
    await waitForOpen(ws);

    ws.close();
    server.close();
});
