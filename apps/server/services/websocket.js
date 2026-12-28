const { WebSocketServer } = require('ws');

let wss = null;

function initialize(server) {
    wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (request, socket, head) => {
        const [pathname] = request.url.split('?');

        if (pathname === '/wsLog') {
            wss.handleUpgrade(request, socket, head, ws => {
                wss.emit('connection', ws, request);
            });
        } else {
            socket.destroy();
        }
    });

    wss.on('connection', ws => {
        console.log('WebSocket client connected to /wsLog');

        ws.on('error', error => {
            console.warn(`WebSocket client error on /wsLog: ${error.message}`);
        });

        ws.on('close', () => {
            console.log('WebSocket client disconnected from /wsLog');
        });
    });
}

function broadcast(data) {
    if (!wss) {
        return;
    }

    const message = JSON.stringify(data);

    wss.clients.forEach(client => {
        if (client.readyState === 1) {
            // WebSocket.OPEN
            client.send(message);
        }
    });
}

module.exports = {
    initialize,
    broadcast
};
