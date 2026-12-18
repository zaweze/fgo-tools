import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

export function resetDir(dir) {
    fs.rmSync(dir, {recursive: true, force: true});
    fs.mkdirSync(dir, {recursive: true});
}

/**
 * 准备打包暂存目录；如果目标目录（例如 dist 下的目录）正被运行中的程序占用，
 * 退回到 build 下的临时目录构建，zip 内容与文件名保持不变。
 */
export function prepareStagingDir(stagingDir, fallbackBase) {
    try {
        resetDir(stagingDir);
        return stagingDir;
    } catch (err) {
        if (!err || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
        const fallback = path.join(fallbackBase, path.basename(stagingDir));
        resetDir(fallback);
        console.warn(`暂存目录正被占用（${path.basename(stagingDir)}），改为在 ${fallback} 构建并更新 zip`);
        return fallback;
    }
}
export function copyPublicAssets(publicDir, destPublicDir) {
    const imagesDir = path.resolve(publicDir, 'images');
    fs.cpSync(publicDir, destPublicDir, {
        recursive: true,
        filter: (source) => path.resolve(source) !== imagesDir
    });
}

export function zipDirectory(sourceDir, zipPath) {
    fs.mkdirSync(path.dirname(zipPath), {recursive: true});
    fs.rmSync(zipPath, {force: true});
    if (process.platform === 'win32') {
        // Windows 自带 bsdtar（tar.exe）更可靠：PowerShell Compress-Archive 会静默跳过超过 100MB 的单个文件
        // （SEA 单 exe 约 102MB，导致 zip 里缺少 exe）。
        try {
            execFileSync('tar.exe', ['-a', '-cf', zipPath, '-C', path.dirname(sourceDir), path.basename(sourceDir)], {
                stdio: ['ignore', 'inherit', 'inherit']
            });
            if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0) return;
        } catch (err) {
            fs.rmSync(zipPath, {force: true});
        }
        const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
        const command = `Compress-Archive -Path ${quote(sourceDir)} -DestinationPath ${quote(zipPath)} -Force`;
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
            stdio: ['ignore', 'inherit', 'inherit']
        });
        return;
    }
    execFileSync('zip', ['-qr', zipPath, path.basename(sourceDir)], {
        cwd: path.dirname(sourceDir),
        stdio: ['ignore', 'inherit', 'inherit']
    });
}

export function copyFileIfExists(source, dest) {
    if (!fs.existsSync(source)) return false;
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.copyFileSync(source, dest);
    return true;
}

export function parseFlags(argv = process.argv.slice(2)) {
    return {
        noZip: argv.includes('--no-zip'),
        noSign: argv.includes('--no-sign')
    };
}
