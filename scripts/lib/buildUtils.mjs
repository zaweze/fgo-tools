import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

export function resetDir(dir) {
    fs.rmSync(dir, {recursive: true, force: true});
    fs.mkdirSync(dir, {recursive: true});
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
        noZip: argv.includes('--no-zip')
    };
}
