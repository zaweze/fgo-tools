import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {rewriteModuleImports} = require('../server/servedModules.js');

test('rewriteModuleImports 给相对 ES 模块引用追加版本参数', () => {
    const source = [
        "import { a } from './modules/a.js';",
        "import './side-effect.js';",
        "export * from './modules/b.js';",
        "const lazy = import('./modules/c.js');",
        "import x from '/absolute/mod.js';",
        "import y from './modules/a.js?v=old';"
    ].join('\n');
    const out = rewriteModuleImports(source, '1.1.0-abcd1234');
    assert.match(out, /from '\.\/modules\/a\.js\?v=1\.1\.0-abcd1234';/);
    assert.match(out, /import '\.\/side-effect\.js\?v=1\.1\.0-abcd1234';/);
    assert.match(out, /export \* from '\.\/modules\/b\.js\?v=1\.1\.0-abcd1234';/);
    assert.match(out, /import\('\.\/modules\/c\.js\?v=1\.1\.0-abcd1234'\)/);
    assert.match(out, /from '\/absolute\/mod\.js';/);
    assert.match(out, /from '\.\/modules\/a\.js\?v=1\.1\.0-abcd1234';/);
    assert.equal(out.includes('?v=old'), false);
});

test('仓库内前端所有相对 JS import 都能被重写', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const {fileURLToPath} = await import('node:url');
    const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
    const files = [
        'app.js',
        'teamBondPlanner.js',
        'optimal-bond-worker.js',
        ...fs.readdirSync(path.join(publicDir, 'modules')).filter(name => name.endsWith('.js')).map(name => `modules/${name}`)
    ];
    for (const rel of files) {
        const source = fs.readFileSync(path.join(publicDir, rel), 'utf8');
        const out = rewriteModuleImports(source, 'test-v1');
        // 重写后不能再有未带版本参数的相对 .js 引用
        const unversioned = /from\s*['"]\.{1,2}\/[^'"?]+\.js['"]|import\s*['"]\.{1,2}\/[^'"?]+\.js['"]/.test(out);
        assert.equal(unversioned, false, `${rel} 仍有未加版本参数的相对 import`);
    }
});
