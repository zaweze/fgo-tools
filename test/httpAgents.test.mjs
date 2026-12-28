import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {
    normalizeProxyUrl,
    getHttpAgentsForProxyUrl,
    getHttpAgents,
    closeHttpAgents
} = require('../server/httpAgents.js');
const localConfig = require('../server/localConfig.js');

test('normalizeProxyUrl：补全协议、去除尾部斜杠并拒绝不支持的地址', () => {
    assert.equal(normalizeProxyUrl(''), '');
    assert.equal(normalizeProxyUrl('127.0.0.1:10808'), 'http://127.0.0.1:10808');
    assert.equal(normalizeProxyUrl(' http://127.0.0.1:10808/ '), 'http://127.0.0.1:10808');
    assert.equal(normalizeProxyUrl('https://user:pass@proxy.example:8443'), 'https://user:pass@proxy.example:8443');
    assert.throws(() => normalizeProxyUrl('socks5://127.0.0.1:10808'), /仅支持 http:\/\/ 或 https:\/\/ 代理/);
    assert.throws(() => normalizeProxyUrl('http://127.0.0.1:10808/path'), /只应包含协议、主机、端口/);
    assert.throws(() => normalizeProxyUrl('http://'), /代理地址格式不正确/);
});

test('getHttpAgentsForProxyUrl：直连与代理 Agent 分离并按代理地址缓存', () => {
    try {
        const direct = getHttpAgentsForProxyUrl('');
        assert.equal(getHttpAgentsForProxyUrl(''), direct);
        assert.equal(direct.httpsAgent.constructor.name, 'Agent');
        assert.equal(direct.httpAgent.constructor.name, 'Agent');

        const proxied = getHttpAgentsForProxyUrl('127.0.0.1:10808');
        assert.equal(proxied.proxyUrl, 'http://127.0.0.1:10808');
        assert.equal(proxied.httpsAgent.constructor.name, 'HttpsProxyAgent');
        assert.equal(proxied.httpAgent.constructor.name, 'HttpProxyAgent');
        assert.equal(proxied.httpsAgent.proxy.hostname, '127.0.0.1');
        assert.equal(proxied.httpsAgent.proxy.port, '10808');
        assert.equal(getHttpAgentsForProxyUrl('http://127.0.0.1:10808'), proxied);
    } finally {
        closeHttpAgents();
    }
});

test('getHttpAgents：每次请求前读取最新本地代理配置', () => {
    const originalGet = localConfig.get;
    try {
        localConfig.get = () => ({...originalGet(), proxyUrl: '127.0.0.1:10808'});
        const proxied = getHttpAgents();
        assert.equal(proxied.proxyUrl, 'http://127.0.0.1:10808');

        localConfig.get = () => ({...originalGet(), proxyUrl: ''});
        const direct = getHttpAgents();
        assert.equal(direct.proxyUrl, '');
        assert.notEqual(direct.httpsAgent, proxied.httpsAgent);
    } finally {
        localConfig.get = originalGet;
        closeHttpAgents();
    }
});
