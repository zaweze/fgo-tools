// 服务端访问 Atlas 时共用的 HTTP(S) Agent。
// 代理地址来自 config.local.json 的 proxyUrl，修改后后续请求会自动使用新配置。
const http = require('node:http');
const https = require('node:https');
const {HttpsProxyAgent} = require('https-proxy-agent');
const {HttpProxyAgent} = require('http-proxy-agent');
const config = require('../config');
const localConfig = require('./localConfig');

const agentsByProxy = new Map();
const warnedInvalidProxy = new Set();

function normalizeProxyUrl(value) {
    const input = typeof value === 'string' ? value.trim() : '';
    if (!input) return '';

    let candidate = input;
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(candidate)) {
        candidate = `http://${candidate}`;
    }

    let parsed;
    try {
        parsed = new URL(candidate);
    } catch {
        throw new Error('代理地址格式不正确');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持 http:// 或 https:// 代理');
    }
    if (!parsed.hostname) {
        throw new Error('代理地址缺少主机名');
    }
    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
        throw new Error('代理地址只应包含协议、主机、端口（可包含账号密码）');
    }

    return parsed.href.endsWith('/') ? parsed.href.slice(0, -1) : parsed.href;
}

function getHttpAgentsForProxyUrl(proxyUrl) {
    const normalized = normalizeProxyUrl(proxyUrl);
    const key = normalized || 'direct';
    if (agentsByProxy.has(key)) return agentsByProxy.get(key);

    const maxSockets = config.dataUpdate.maxSockets || config.dataUpdate.concurrencyLimit || 16;
    const agentOptions = {keepAlive: true, maxSockets};
    const agents = normalized
        ? {
            proxyUrl: normalized,
            httpsAgent: new HttpsProxyAgent(normalized, agentOptions),
            httpAgent: new HttpProxyAgent(normalized, agentOptions)
        }
        : {
            proxyUrl: '',
            httpsAgent: new https.Agent(agentOptions),
            httpAgent: new http.Agent(agentOptions)
        };
    agentsByProxy.set(key, agents);
    return agents;
}

function getHttpAgents() {
    const configured = localConfig.get().proxyUrl;
    try {
        return getHttpAgentsForProxyUrl(configured);
    } catch (err) {
        if (!warnedInvalidProxy.has(configured)) {
            warnedInvalidProxy.add(configured);
            console.warn(`本地配置中的代理地址无效（${err.message}），将使用直连。`);
        }
        return getHttpAgentsForProxyUrl('');
    }
}

function closeHttpAgents() {
    for (const agents of agentsByProxy.values()) {
        agents.httpsAgent.destroy();
        agents.httpAgent.destroy();
    }
    agentsByProxy.clear();
}

module.exports = {
    normalizeProxyUrl,
    getHttpAgentsForProxyUrl,
    getHttpAgents,
    closeHttpAgents
};
