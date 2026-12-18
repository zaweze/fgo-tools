// 端口占用时探测该端口上是否已经运行着本应用
const http = require('http');

function probeAppVersion(port, options = {}) {
    const host = options.host || '127.0.0.1';
    const timeout = options.timeout || 1500;
    return new Promise((resolve) => {
        const req = http.get({host, port, path: '/api/version', timeout}, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
                body += chunk;
                if (body.length > 4096) req.destroy();
            });
            res.on('end', () => {
                if (res.statusCode !== 200) return resolve(null);
                try {
                    const json = JSON.parse(body);
                    if (json && typeof json.version === 'string') return resolve(json);
                } catch (err) {
                    // 不是本应用
                }
                resolve(null);
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(null));
    });
}

module.exports = {probeAppVersion};
