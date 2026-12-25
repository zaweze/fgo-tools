import fs from 'node:fs';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';

export function resetDir(dir) {
    fs.rmSync(dir, {recursive: true, force: true});
    fs.mkdirSync(dir, {recursive: true});
}

/**
 * 准备打包暂存目录；如果目标目录（例如 dist 下的目录）正被运行中的程序占用，
 * 退回到 build 下的临时目录构建，压缩包内容与文件名保持不变。
 */
export function prepareStagingDir(stagingDir, fallbackBase) {
    try {
        resetDir(stagingDir);
        return stagingDir;
    } catch (err) {
        if (!err || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
        const fallback = path.join(fallbackBase, path.basename(stagingDir));
        resetDir(fallback);
        console.warn(`暂存目录正被占用（${path.basename(stagingDir)}），改为在 ${fallback} 构建并更新压缩包`);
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

export function find7z(env = process.env) {
    const candidates = [];
    if (env.SEVEN_ZIP) candidates.push(env.SEVEN_ZIP);
    if (process.platform === 'win32') {
        const where = spawnSync('where', ['7z.exe'], {encoding: 'utf8', windowsHide: true});
        if (where.status === 0) {
            for (const line of String(where.stdout || '').split(/\r?\n/)) {
                if (line.trim()) candidates.push(line.trim());
            }
        }
        for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
            if (!root) continue;
            for (const name of ['7z.exe', '7zz.exe']) candidates.push(path.join(root, '7-Zip', name));
        }
    } else {
        candidates.push('7z', '7zz');
    }
    for (const candidate of candidates) {
        if (!candidate) continue;
        try {
            if (path.isAbsolute(candidate) || candidate.includes(path.sep)) {
                if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
            } else {
                const probe = spawnSync(candidate, ['--help'], {encoding: 'utf8', windowsHide: true});
                if (!probe.error) return candidate;
            }
        } catch (err) {
            // 继续找下一个候选路径
        }
    }
    return '';
}

export function archiveDirectory7z(sourceDir, archivePath, options = {}) {
    const sevenZip = options.sevenZip || options.env?.SEVEN_ZIP || find7z(options.env || process.env);
    if (!sevenZip) {
        throw new Error('未找到 7-Zip（7z.exe）。请安装 7-Zip，或用环境变量 SEVEN_ZIP 指定 7z.exe 路径');
    }
    fs.mkdirSync(path.dirname(archivePath), {recursive: true});
    fs.rmSync(archivePath, {force: true});
    const level = String(options.level || '5');
    execFileSync(sevenZip, ['a', '-t7z', `-mx=${level}`, archivePath, path.basename(sourceDir)], {
        cwd: path.dirname(sourceDir),
        stdio: ['ignore', 'inherit', 'inherit']
    });
    if (!fs.existsSync(archivePath) || fs.statSync(archivePath).size === 0) {
        throw new Error(`7-Zip 未生成有效压缩包：${archivePath}`);
    }
    return archivePath;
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
        // 默认同时生成 zip；需要只保留 7z 时传 --no-zip（--with-zip 仍兼容）
        withZip: !argv.includes('--no-zip')
    };
}
