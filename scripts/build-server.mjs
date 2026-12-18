// 用 esbuild 把后端打包成单个 CJS 文件（便携包与 SEA 共用）
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadEsbuild} from './lib/esbuild.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(scriptDir, '..');

export async function bundleServer(options = {}) {
    const appRoot = options.appRoot || repoRoot;
    const outfile = options.outfile || path.join(appRoot, 'build', 'server.cjs');
    fs.mkdirSync(path.dirname(outfile), {recursive: true});
    const esbuild = await loadEsbuild();
    await esbuild.build({
        entryPoints: [path.join(appRoot, 'server', 'server.js')],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node18',
        minify: false,
        sourcemap: false,
        legalComments: 'none',
        logLevel: options.logLevel || 'warning'
    });
    return outfile;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const outfile = await bundleServer();
    const size = fs.statSync(outfile).size;
    console.log(`后端已打包：${path.relative(repoRoot, outfile)}（${(size / 1024).toFixed(1)} KB）`);
}
