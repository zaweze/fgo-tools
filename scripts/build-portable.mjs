// 阶段 1：A1 便携包（node.exe + esbuild 后端 bundle + public 资源 + .cmd 启动器）
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeBuildInfo} from './build-info.mjs';
import {bundleServer, repoRoot} from './build-server.mjs';
import {prepareStagingDir, copyPublicAssets, copyFileIfExists, archiveDirectory7z, zipDirectory, parseFlags} from './lib/buildUtils.mjs';

const LAUNCHER = `@echo off
setlocal
set "APP_ROOT=%~dp0"
if not defined BIND_HOST set "BIND_HOST=127.0.0.1"
"%~dp0node.exe" "%~dp0server.cjs" %*
`;

async function main() {
    const flags = parseFlags();
    const info = writeBuildInfo();
    const version = info.version;
    // 产物目录不带版本号；压缩包文件名保留版本号
    const folderName = 'fgo-tools-win-x64-portable';
    const packageName = `fgo-tools-v${version}-win-x64-portable`;
    const sevenzPath = path.join(repoRoot, 'dist', `${packageName}.7z`);
    const zipPath = path.join(repoRoot, 'dist', `${packageName}.zip`);

    const bundlePath = await bundleServer();
    const stagingDir = prepareStagingDir(path.join(repoRoot, 'dist', folderName), path.join(repoRoot, 'build', 'portable-staging'));
    copyPublicAssets(path.join(repoRoot, 'public'), path.join(stagingDir, 'public'));
    fs.copyFileSync(bundlePath, path.join(stagingDir, 'server.cjs'));
    fs.copyFileSync(process.execPath, path.join(stagingDir, 'node.exe'));
    fs.writeFileSync(path.join(stagingDir, 'fgo-tools.cmd'), LAUNCHER, 'utf8');
    copyFileIfExists(path.join(repoRoot, 'package.json'), path.join(stagingDir, 'package.json'));
    copyFileIfExists(path.join(repoRoot, 'LICENSE'), path.join(stagingDir, 'LICENSE'));
    copyFileIfExists(path.join(repoRoot, 'README.md'), path.join(stagingDir, 'README.md'));

    archiveDirectory7z(stagingDir, sevenzPath);
    const archives = [path.relative(repoRoot, sevenzPath)];
    if (flags.withZip) {
        zipDirectory(stagingDir, zipPath);
        archives.push(path.relative(repoRoot, zipPath));
    }
    console.log(`便携包已生成：${path.relative(repoRoot, stagingDir)} + ${archives.join(' + ')}`);
    console.log(`  版本 v${version}（${info.commit}${info.dirty ? '-dirty' : ''}），资源版本 ${info.assetVersion}`);
    console.log('  启动方式：解压后双击 fgo-tools.cmd（首次启动会自动下载数据与图片）');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    main().catch((err) => {
        console.error('构建便携包失败:', err);
        process.exitCode = 1;
    });
}
