import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {patchHttpMitmProxySource} from '../scripts/patch-http-mitm-proxy.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('http-mitm-proxy 补丁修复根证书与站点证书的跨年有效期计算', () => {
    const buggy = [
        '            cert.validity.notAfter = new Date();',
        '            cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 1);',
        '        certServer.validity.notAfter = new Date();',
        '        certServer.validity.notAfter.setFullYear(certServer.validity.notBefore.getFullYear() + 1);'
    ].join('\n');
    const fixed = patchHttpMitmProxySource(buggy);
    assert.match(fixed, /cert\.validity\.notAfter\.setFullYear\(cert\.validity\.notAfter\.getFullYear\(\) \+ 1\);/);
    assert.match(fixed, /certServer\.validity\.notAfter\.setFullYear\(certServer\.validity\.notAfter\.getFullYear\(\) \+ 1\);/);
    assert.doesNotMatch(fixed, /validity\.notAfter\.setFullYear\(\s*cert(?:Server)?\.validity\.notBefore/);
    // 幂等：已修复内容再次执行不再变化
    assert.equal(patchHttpMitmProxySource(fixed), fixed);
});

test('已安装的 http-mitm-proxy 运行时文件包含有效期修复', () => {
    const caFile = path.join(repoRoot, 'node_modules/http-mitm-proxy/dist/lib/ca.js');
    const source = fs.readFileSync(caFile, 'utf8');
    assert.doesNotMatch(source, /validity\.notAfter\.setFullYear\(\s*cert(?:Server)?\.validity\.notBefore/);
    assert.match(source, /certServer\.validity\.notAfter\.setFullYear\(certServer\.validity\.notAfter\.getFullYear\(\) \+ 1\)/);
});
