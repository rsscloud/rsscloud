const { WebSocketServer } = require('ws');

const LOGS_PATH = /^\/s\/([^/]+)\/logs$/;

// Per-session socklog WebSocket feed. `attach(server)` wires the upgrade
// handling once the real http.Server exists (after `.listen()`); `broadcast`
// only needs the session store, so route handlers can use it immediately.
function createSessionSockets({ sessionStore }) {
    const wss = new WebSocketServer({ noServer: true });

    function attach(server) {
        server.on('upgrade', (request, socket, head) => {
            const [pathname] = request.url.split('?');
            const match = LOGS_PATH.exec(pathname);
            const session = match && sessionStore.get(match[1]);

            if (!session) {
                socket.destroy();
                return;
            }

            wss.handleUpgrade(request, socket, head, ws => {
                session.sockets.add(ws);
                ws.on('error', error => {
                    console.warn(`Log socket error: ${error.message}`);
                });
                ws.on('close', () => session.sockets.delete(ws));
            });
        });
    }

    // Purely live — nothing is stored server-side, so a socket connecting
    // late only sees whatever happens after it connects.
    function broadcast(sessionId, entry) {
        const session = sessionStore.get(sessionId);
        if (!session) {
            return;
        }

        const message = JSON.stringify(entry);
        for (const ws of session.sockets) {
            if (ws.readyState === ws.OPEN) {
                ws.send(message);
            }
        }
    }

    return { attach, broadcast };
}

module.exports = { createSessionSockets };
