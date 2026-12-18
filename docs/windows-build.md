# Windows 可执行文件：文件版本资源、图标与代码签名

本文说明 `fgo-tools.exe`（Node SEA 单 exe）的文件版本资源、图标与 Authenticode 代码签名的构建方式。

构建前置：Node.js 需支持 `--build-sea`（本项目使用 Node 26；`npm install` 会安装 `esbuild` 与 `rcedit`）。签名需要 Windows SDK 的 `signtool.exe`（GitHub `windows-latest` 自带；本地未在 PATH 时脚本会自动搜索 `Windows Kits\10\bin`，也可用 `SIGNTOOL_PATH` 指定）。

## 文件版本资源与图标

`npm run build:sea` 在 Windows 上会自动执行 [scripts/win-resources.mjs](../scripts/win-resources.mjs)，通过 `rcedit` 写入：

| 字段 | 值 |
|---|---|
| `ProductName` | `FGO Bond Calculator` |
| `FileDescription` | `FGO 羁绊计算器` |
| `CompanyName` | `fgo-tools contributors` |
| `LegalCopyright` | `Copyright © 2026 fgo-tools contributors. AGPL-3.0-or-later` |
| `OriginalFilename` | `fgo-tools.exe` |
| `InternalName` | `fgo-tools` |
| `FileVersion` / `ProductVersion` | SemVer 转四位数字，例如 `1.1.0.0` |
| `Comments` | `v<version> (<commit>[-dirty]), built <buildTime>` |
| 图标 | `assets/fgo-tools.ico`（16/24/32/48/64/128/256 多尺寸，透明背景） |

图标来源图片经过去背景（按与背景色距离生成软 alpha，并从深色背景中反解边缘颜色）、方形裁剪与高质量放大，母版保存为 `assets/fgo-tools.png`（512×512，透明 PNG），`public/favicon.ico` 使用同一图标。可通过 `APP_ICON` 环境变量指定其他 `.ico`。

### 为什么构建脚本要清理旧证书表

Node 26 的 `--build-sea` 会在原 `node.exe` 的 Authenticode 证书表位置插入新的 `.rsrc` 节，但 PE 可选头的 Security Directory 仍指向旧偏移/旧大小；此时 `signtool` 会报 `0x800700C1`（bad exe format）无法签名。构建脚本在 `rcedit` 前后调用 `stripEmbeddedSignature` 把 Security Directory 清零，并在文件末尾恰好是旧证书表 overlay 时裁掉它，然后再签名。资源写入顺序固定为：`--build-sea` → 清理旧证书表 → `rcedit` 写版本/图标 → 清理旧证书表 → 代码签名 → 打包 zip。

## 代码签名

签名由 [scripts/sign-windows.mjs](../scripts/sign-windows.mjs) 调用 Windows SDK 的 `signtool.exe` 完成。构建时**配置了下列任一证书变量才会签名**，未配置时输出提示并生成未签名 exe（本地开发无需证书）。

| 环境变量 | 说明 |
|---|---|
| `WINDOWS_CERT_PFX` | 代码签名证书 `.pfx` 文件路径 |
| `WINDOWS_CERT_PFX_BASE64` | `.pfx` 内容的 base64（适合 GitHub Actions Secret） |
| `WINDOWS_CERT_THUMBPRINT` | 当前用户证书存储中的证书指纹（`CurrentUser\My`） |
| `WINDOWS_CERT_PASSWORD` | `.pfx` 密码 |
| `WINDOWS_TIMESTAMP_URL` | 时间戳服务，默认 `http://timestamp.digicert.com`（空值也使用默认）；设为 `none`/`off` 关闭时间戳 |
| `WINDOWS_DISABLE_TIMESTAMP` | 设为 `1` 关闭时间戳签名（本地测试可用） |
| `WINDOWS_REQUIRE_TIMESTAMP` | 设为 `1` 时时间戳失败直接报错，不退回无时间戳签名 |
| `WINDOWS_SIGN_DESCRIPTION` | 签名描述，默认 `FGO 羁绊计算器` |
| `SIGNTOOL_PATH` | 手动指定 `signtool.exe` 路径；未指定时依次搜索 PATH 与 `Windows Kits\10\bin` |

本地使用 PFX 签名：

```powershell
$env:WINDOWS_CERT_PFX = 'C:\certs\fgo-tools-code-signing.pfx'
$env:WINDOWS_CERT_PASSWORD = '<密码>'
npm run build:sea
```

CI 推荐在仓库 Secrets 中配置 `WINDOWS_CERT_PFX_BASE64`（`[Convert]::ToBase64String([IO.File]::ReadAllBytes('code.pfx'))` 的结果）与 `WINDOWS_CERT_PASSWORD`，可选 `WINDOWS_CERT_THUMBPRINT` 与变量 `WINDOWS_TIMESTAMP_URL`。`.github/workflows/release.yml` 会把它们传入构建步骤，并在构建后校验文件版本资源、`--version` 输出与签名状态；未配置证书时会在日志中给出 warning，产物保持未签名。

- 时间戳失败时会依次尝试 DigiCert、Sectigo，最后退回不带时间戳的签名（可用 `WINDOWS_REQUIRE_TIMESTAMP=1` 禁止退回）。
- 需要跳过签名（例如本地只验证资源）时运行 `node scripts/build-sea.mjs --no-sign`。
- 自签名证书只适合本地验证：`Get-AuthenticodeSignature` 会显示 `UnknownError`（证书链不受信任），SmartScreen 仍会提示；正式分发需要 CA 签发的代码签名证书（OV/EV），并在签名后确认状态为 `Valid`。

验证签名与文件属性：

```powershell
Get-AuthenticodeSignature path\to\fgo-tools.exe | Format-List Status,SignerCertificate
(Get-Item path\to\fgo-tools.exe).VersionInfo | Format-List *
.\fgo-tools.exe --version
```

> 便携包（`fgo-tools.cmd` + `node.exe`）没有自有 exe，不写入文件版本资源也不签名；需要签名的分发请使用 SEA 单 exe。
