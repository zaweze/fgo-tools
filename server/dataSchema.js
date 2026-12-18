// 服务端生成数据的 schema 版本与读取兼容
const BOND_CE_SCHEMA_VERSION = 1;
const CONSOLIDATED_SERVANTS_SCHEMA_VERSION = 1;

function isBondCECatalogCurrent(catalog) {
    return !!catalog
        && typeof catalog === 'object'
        && catalog.schemaVersion === BOND_CE_SCHEMA_VERSION
        && Array.isArray(catalog.ces)
        && Array.isArray(catalog.types);
}

function isConsolidatedServantsCurrent(document) {
    return !!document
        && typeof document === 'object'
        && !Array.isArray(document)
        && document.schemaVersion === CONSOLIDATED_SERVANTS_SCHEMA_VERSION
        && Array.isArray(document.servants);
}

/**
 * 兼容读取 consolidated_servants*.json：
 * 新格式是 {schemaVersion, generatedAt, label, count, servants: [...]}，旧格式直接是数组。
 */
function parseConsolidatedServants(raw) {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(parsed)) {
        return {servants: parsed, schemaVersion: null, generatedAt: null, legacy: true};
    }
    if (parsed && Array.isArray(parsed.servants)) {
        return {
            servants: parsed.servants,
            schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : null,
            generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : null,
            legacy: false
        };
    }
    throw new Error('合并从者数据格式无效：缺少 servants 数组');
}

function buildConsolidatedDocument(servants, options = {}) {
    return {
        schemaVersion: CONSOLIDATED_SERVANTS_SCHEMA_VERSION,
        generatedAt: options.generatedAt || new Date().toISOString(),
        label: options.label || 'CN',
        count: servants.length,
        servants
    };
}

module.exports = {
    BOND_CE_SCHEMA_VERSION,
    CONSOLIDATED_SERVANTS_SCHEMA_VERSION,
    isBondCECatalogCurrent,
    isConsolidatedServantsCurrent,
    parseConsolidatedServants,
    buildConsolidatedDocument
};
