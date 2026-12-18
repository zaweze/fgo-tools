// 加载 esbuild：优先项目依赖；本地受限环境下回退到 .build-tools 中的临时安装
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export async function loadEsbuild() {
    try {
        const mod = await import('esbuild');
        return mod.default || mod;
    } catch (err) {
        const here = path.dirname(fileURLToPath(import.meta.url));
        const fallback = path.resolve(here, '../../.build-tools/node_modules/esbuild/lib/main.js');
        try {
            const mod = await import(pathToFileURL(fallback).href);
            return mod.default || mod;
        } catch (fallbackErr) {
            throw new Error(`无法加载 esbuild，请先运行 npm install。原始错误：${err.message}`);
        }
    }
}
