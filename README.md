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
├── public/                 # 前端静态资源
│   ├── index.html          # 主页面
│   ├── app.js              # 核心交互逻辑
│   ├── optimal-bond-worker.js # 编队计算 Web Worker
│   └── images/servants/    # 从者头像缓存
├── data/                   # 本地数据存储
│   ├── basic_servant.json  # 基础从者列表
│   └── servant_details/    # 从者技能/特性详情
├── server/                 # 服务端逻辑
│   ├── server.js           # Express 服务器
│   ├── routes/api.js       # 数据接口
│   └── downloadServantData.js # 数据同步脚本
└── package.json            # 依赖管理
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
   访问 [http://localhost:3000](http://localhost:3000) 即可开始使用。

## 📈 待办事项 (TODO)
- [ ] 活动配置一键导入
- [ ] 牵绊满级 (Lv.10/15) 剩余经验计算提示
- [ ] 导出编队图片/链接

---
*Inspired by the Grand Order community.*
