import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {probeAppVersion} = require('../server/portCheck.js');

function startServer(handler) {
    return new Promise((resolve) => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

test('probeAppVersion 能识别本应用，对其他服务返回 null', async () => {
    const appServer = await startServer((req, res) => {
        if (req.url === '/api/version') {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({version: '1.2.3'}));
            return;
        }
        res.statusCode = 404;
        res.end();
    });
    try {
        const info = await probeAppVersion(appServer.address().port);
        assert.equal(info.version, '1.2.3');
    } finally {
        await new Promise((resolve) => appServer.close(resolve));
    }

    const otherServer = await startServer((req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end('<html>not this app</html>');
    });
    try {
        assert.equal(await probeAppVersion(otherServer.address().port), null);
    } finally {
        await new Promise((resolve) => otherServer.close(resolve));
    }
});
