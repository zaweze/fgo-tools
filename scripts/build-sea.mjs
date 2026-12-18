// 阶段 2：A2 Node SEA 单 exe（esbuild 后端 bundle + Node 官方 --build-sea）
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {writeBuildInfo} from './build-info.mjs';
import {bundleServer, repoRoot} from './build-server.mjs';
import {prepareStagingDir, copyPublicAssets, copyFileIfExists, zipDirectory, parseFlags} from './lib/buildUtils.mjs';
import {applyWindowsResources} from './win-resources.mjs';
import {signWindowsFile} from './sign-windows.mjs';

async function main() {
    const flags = parseFlags();
    const info = writeBuildInfo();
    const version = info.version;
    const folderName = `fgo-tools-v${version}-win-x64`;
    const zipPath = path.join(repoRoot, 'dist', `${folderName}.zip`);

    const bundlePath = await bundleServer();
    fs.mkdirSync(path.join(repoRoot, 'build'), {recursive: true});
    const seaConfigPath = path.join(repoRoot, 'build', 'sea-config.json');
    const seaOutput = path.join(repoRoot, 'build', 'fgo-tools-sea.exe');
    const seaConfig = {
        main: bundlePath,
        output: seaOutput,
        disableExperimentalSEAWarning: true,
        useCodeCache: false,
        useSnapshot: false
    };
    fs.writeFileSync(seaConfigPath, `${JSON.stringify(seaConfig, null, 2)}\n`, 'utf8');
    fs.rmSync(seaOutput, {force: true});
    console.log('正在构建 Node SEA 可执行文件（node --build-sea）...');
    execFileSync(process.execPath, ['--build-sea', seaConfigPath], {stdio: 'inherit'});

    const stagingDir = prepareStagingDir(path.join(repoRoot, 'dist', folderName), path.join(repoRoot, 'build', 'sea-staging'));
    const stagedExe = path.join(stagingDir, 'fgo-tools.exe');
    fs.copyFileSync(seaOutput, stagedExe);

    if (process.platform === 'win32') {
        await applyWindowsResources(stagedExe, info);
        console.log(`已写入文件版本资源与图标（v${info.version} / ${info.commit}）`);
        if (flags.noSign) {
            console.log('按 --no-sign 跳过代码签名');
        } else {
            const signResult = await signWindowsFile(stagedExe, {description: `FGO 羁绊计算器 v${info.version}`});
            if (signResult.signed) {
                const ts = signResult.timestamped ? `时间戳 ${signResult.timestampUrl}` : '未加时间戳';
                console.log(`代码签名完成：${signResult.verify.subject}（状态 ${signResult.verify.status}，${ts}）`);
            } else {
                console.log('未配置代码签名证书（WINDOWS_CERT_PFX / WINDOWS_CERT_PFX_BASE64 / WINDOWS_CERT_THUMBPRINT），跳过签名');
            }
        }
    } else {
        console.warn('非 Windows 平台：跳过 exe 资源写入与代码签名');
    }

    copyPublicAssets(path.join(repoRoot, 'public'), path.join(stagingDir, 'public'));
    copyFileIfExists(path.join(repoRoot, 'package.json'), path.join(stagingDir, 'package.json'));
    copyFileIfExists(path.join(repoRoot, 'LICENSE'), path.join(stagingDir, 'LICENSE'));
    copyFileIfExists(path.join(repoRoot, 'README.md'), path.join(stagingDir, 'README.md'));

    if (!flags.noZip) zipDirectory(stagingDir, zipPath);
    console.log(`SEA 单 exe 已生成：${path.relative(repoRoot, path.join(stagingDir, 'fgo-tools.exe'))}${flags.noZip ? '' : ` + ${path.relative(repoRoot, zipPath)}`}`);
    console.log(`  版本 v${version}（${info.commit}${info.dirty ? '-dirty' : ''}），资源版本 ${info.assetVersion}`);
    console.log('  启动方式：保持 fgo-tools.exe 与 public 目录同级，双击 fgo-tools.exe');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    main().catch((err) => {
        console.error('构建 SEA 失败:', err);
        process.exitCode = 1;
    });
}
