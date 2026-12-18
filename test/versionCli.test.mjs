import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('server.js --version 输出版本与 commit 并退出', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const result = spawnSync(process.execPath, ['server/server.js', '--version'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 15000
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`^fgo-tools v${pkg.version.replace(/\./g, '\\.')} \\([0-9a-z-]+\\)\\s*$`));
});
