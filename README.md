# ✨ FGO Friendship Calculator (FGO 牵绊计算器)

一个专为 Fate/Grand Order 玩家设计的牵绊收益最优化工具。支持多维度筛选、智能算法推荐，助你快速组建最高效率的刷牵绊队伍。

## ✨ 功能亮点

- **🚀 最优牵绊编队算法**
  - 基于 **Web Worker** 的异步多线程计算，通过高性能组合优化算法，自动从当前持有从者中寻找全局牵绊收益最高的 3 人首发组合。
- **🔍 深度多维度筛选**
  - 实时响应职阶、稀有度、性别、属性及**复杂特性**（如：Fate/stay night 从者、人类威胁等）的组合过滤。
- **💡 智能替换建议**
  - 计算结果支持“同加成从者”展示。如果最优组合中的某位从者不方便上场，系统会列出所有具有相同牵绊加成的替代人选。
- **🔄 数据自动化同步**
  - 内置服务端抓取脚本，自动同步 Atlas Academy API 最新数据，并支持 Base64 自动解码与增量下载，确保数据始终与日服/简中服同步。
- **🎨 极致交互体验**
  - 响应式布局设计，支持灵衣悬停预览、牵绊等级进度条展示、动态排序及实时分页。

## 📁 项目结构

```
├── public/                     # 前端静态资源
│   ├── index.html              # 主页面（图鉴 + 组队面板）
│   ├── loading.html            # 数据更新中的等待页
│   ├── app.js                  # 图鉴：筛选 / 排序 / 牵绊展示 / 标记升满
│   ├── teamBondPlanner.js      # 组队牵绊规划面板与 Worker 调度
│   ├── optimal-bond-worker.js  # 编队最优化算法（Web Worker）
│   ├── styles.css
│   ├── modules/                # 页面与 Worker 共用的纯逻辑
│   │   ├── constants.js        # 队伍规模、Cost 下限、礼装加成表、特性名映射
│   │   ├── bondBonusRules.js   # 礼装加成判定唯一真值源
│   │   ├── bondMath.js         # Cost / 队伍合法性 / 全队牵绊结算
│   │   ├── utils.js            # 牵绊上限、特性解析、排序、通用筛选
│   │   └── friendshipApi.js    # 标记升满的请求与两段式确认
│   └── images/servants/        # 从者头像与窄幅立绘缓存
├── data/                       # 本地数据（不入库）
│   ├── basic_servant.json      # Atlas 基础从者数据
│   ├── basic_event.json        # Atlas 基础活动数据
│   ├── nice_servants_full.json # Atlas 全量从者详情
│   ├── nice_events_full.json   # Atlas 全量活动详情
│   ├── consolidated_servants.json # 合并后的从者数据（派生）
│   ├── extra_traits.json       # 特性/再临/灵衣附加特性（派生）
│   ├── toplogin.json           # 账号数据（来自共享目录）
│   ├── marked_friendship.json  # 手动标记的牵绊等级
│   ├── quest_name_cache.json   # 关卡名缓存
│   └── download_cache.json     # 下载条件请求的缓存元数据
├── server/                     # 服务端逻辑
│   ├── server.js               # Express 服务器
│   ├── routes/api.js           # 数据接口
│   └── downloadServantData.js  # 数据同步脚本
├── test/                       # 纯函数单元测试（node --test）
├── config.js                   # 进程级配置
└── package.json                # 依赖管理
```

## 🛠️ 技术栈

- **Runtime**: Node.js
- **Backend**: Express.js
- **Frontend**: Vanilla JS (ES6+), CSS3 (Modern Flex/Grid)
- **Algorithm**: Web Worker Multi-threading Implementation
- **Data Source**: Atlas Academy API

## 🚀 快速开始

1. **安装依赖**:
   ```bash
   npm install
   ```

2. **同步数据**:
   首次运行建议手动更新数据：
   ```bash
   node server/downloadServantData.js
   ```

3. **启动应用**:
   ```bash
   npm start
   ```
   访问 [http://localhost:3001](http://localhost:3001) 即可开始使用（端口可用 `PORT` 覆盖）。
   启动流程结束、数据就绪后会自动用默认浏览器打开该页面。

4. **运行单元测试**:
   ```bash
   npm test
   ```

> 服务器默认监听 `0.0.0.0`，供局域网内访问；只想本机访问时设置 `BIND_HOST=127.0.0.1`。
> 账号数据目录可用 `TOPLOGIN_DIR` 覆盖（默认 `//localhost/toplogin`）。
> 自动打开浏览器可用 `OPEN_BROWSER=0` 关闭、`OPEN_BROWSER=1` 强制开启；`npm run dev`（nodemon 反复重启）下默认不打开。
> 注意：本服务没有鉴权，写接口（标记升满）请只在可信网络内暴露。

## 📈 待办事项 (TODO)
- [ ] 活动配置一键导入
- [ ] 牵绊满级 (Lv.10/15) 剩余经验计算提示
- [ ] 导出编队图片/链接

---
*Inspired by the Grand Order community.*
