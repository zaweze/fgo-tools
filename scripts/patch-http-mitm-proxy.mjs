// 为 http-mitm-proxy 1.1.0 应用本地补丁：修复 1 月 1 日生成的证书有效期错误。
// 上游最新版 1.1.0 尚未修复；npm install 后由 postinstall 自动执行，可重复运行。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

// 原代码用 notBefore.getFullYear() + 1 设置年份；在 1 月 1 日 notBefore 属于上一年，
// 结果 notAfter 仍落在当前年并等于生成时刻，证书立即过期。改为基于 notAfter 自身加一年。
const BUGGY_NOT_AFTER = /(\b(?:cert|certServer)\.validity\.notAfter\.setFullYear\(\s*)(cert|certServer)\.validity\.notBefore\.getFullYear\(\)/g;

export function patchHttpMitmProxySource(source) {
    return source.replace(BUGGY_NOT_AFTER, (_, prefix, name) => `${prefix}${name}.validity.notAfter.getFullYear()`);
}

const targets = [
    'node_modules/http-mitm-proxy/dist/lib/ca.js',
    'node_modules/http-mitm-proxy/lib/ca.ts'
];

let changed = 0;
for (const rel of targets) {
    const file = path.join(repoRoot, rel);
    if (!fs.existsSync(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    const patched = patchHttpMitmProxySource(source);
    if (patched !== source) {
        fs.writeFileSync(file, patched, 'utf8');
        changed++;
        console.log(`[patch-http-mitm-proxy] 已修复 ${rel}`);
    }
}

if (changed === 0) {
    console.log('[patch-http-mitm-proxy] 无需修改（目标已修复或文件不存在）');
}
