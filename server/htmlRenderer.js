// 把构建信息注入 HTML 占位符：{{v}} / {{appVersion}} / {{commit}} / {{buildTime}}
function sanitizeToken(value) {
    return String(value ?? '').replace(/[^A-Za-z0-9._:+-]/g, '');
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function renderHtml(template, buildInfo) {
    const info = buildInfo || {};
    const values = {
        v: sanitizeToken(info.assetVersion || '0'),
        appVersion: sanitizeToken(info.version || ''),
        commit: sanitizeToken(info.commit || ''),
        buildTime: sanitizeToken(info.buildTime || ''),
        dirty: info.dirty ? 'dirty' : ''
    };
    return String(template).replace(/\{\{(v|appVersion|commit|buildTime|dirty)\}\}/g, (match, key) => escapeHtml(values[key]));
}

module.exports = {renderHtml, escapeHtml, sanitizeToken};
