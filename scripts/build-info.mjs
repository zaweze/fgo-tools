// 生成 public/build-info.json：应用版本 / 构建信息 / 资源缓存键
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const buildInfoModule = require('../server/buildInfo.js');

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(scriptDir, '..');
const publicDir = path.join(appRoot, 'public');

export function writeBuildInfo(options = {}) {
    const root = options.appRoot || appRoot;
    const pub = options.publicDir || path.join(root, 'public');
    const info = buildInfoModule.computeBuildInfo({
        appRoot: root,
        publicDir: pub,
        buildTime: new Date().toISOString(),
        ...(options.now ? {now: options.now} : {})
    });
    const outputPath = options.outputPath || path.join(pub, buildInfoModule.BUILD_INFO_FILE);
    fs.mkdirSync(path.dirname(outputPath), {recursive: true});
    fs.writeFileSync(outputPath, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
    return info;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const info = writeBuildInfo();
    console.log(`已生成 public/build-info.json：v${info.version} (${info.commit}${info.dirty ? '-dirty' : ''})，资源版本 ${info.assetVersion}`);
}
