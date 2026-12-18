// 前端 ES 模块的缓存击穿：
// 入口脚本由 index.html 带 ?v=<assetVersion> 加载，模块内部的相对 import 也统一追加同样的版本参数，
// 避免入口是新的、子模块却还是旧缓存。
const fs = require('fs');
const path = require('path');

function rewriteModuleImports(source, assetVersion) {
    const suffix = `?v=${encodeURIComponent(String(assetVersion || '0'))}`;
    // from './x.js' / import './x.js' / import('./x.js') 三类相对模块引用
    const pattern = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"\n]+?\.js)(?:\?[^'"\n]*)?\2/g;
    return String(source).replace(pattern, (match, prefix, quote, spec) =>
        `${prefix}${quote}${spec}${suffix}${quote}`);
}

function createVersionedModuleMiddleware({publicDir, assetVersion, cache = new Map()}) {
    const root = path.resolve(publicDir);
    return function versionedModuleMiddleware(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        if (!req.path.endsWith('.js')) return next();
        if (req.path.startsWith('/images/')) return next();
        let decoded;
        try {
            decoded = decodeURIComponent(req.path);
        } catch (err) {
            return next();
        }
        const filePath = path.resolve(root, `.${decoded}`);
        if (filePath !== root && !filePath.startsWith(root + path.sep)) return next();
        let stat;
        try {
            stat = fs.statSync(filePath);
        } catch (err) {
            return next();
        }
        if (!stat.isFile()) return next();
        const key = `${filePath}:${stat.mtimeMs}:${stat.size}:${assetVersion}`;
        let content = cache.get(key);
        if (content === undefined) {
            try {
                content = rewriteModuleImports(fs.readFileSync(filePath, 'utf8'), assetVersion);
            } catch (err) {
                return next();
            }
            for (const existingKey of cache.keys()) {
                if (existingKey.startsWith(`${filePath}:`)) cache.delete(existingKey);
            }
            cache.set(key, content);
        }
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        if (req.method === 'HEAD') return res.end();
        return res.send(content);
    };
}

module.exports = {rewriteModuleImports, createVersionedModuleMiddleware};
