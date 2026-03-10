# FGO Friendship Calculator

## 项目结构

```
├── public/
│   ├── index.html
│   └── images/
│       └── servants/
├── data/
│   ├── basic_servant.json
│   └── servant_details/
├── server/
│   ├── server.js
│   ├── routes/
│   │   └── api.js
│   └── downloadServantData.js
└── package.json
```

## 功能说明

1. 从者列表展示
2. 多维度筛选功能（职阶、稀有度、性别、属性、特性等）
3. 分页显示（每页 50 条）
4. 灵衣信息展示（支持悬停查看完整列表）
5. 牵绊等级进度显示
6. 排序功能（支持点击表头排序）
7. 数据自动更新（服务器启动时自动下载最新数据）

## 数据下载

项目使用 `downloadServantData.js` 脚本自动下载最新的从者数据和头像：
- 基础从者数据：`data/basic_servant.json`
- 从者详情数据：`data/servant_details/`
- 从者头像图片：`public/images/servants/`

**注意：** 如果数据文件内容为 Base64 编码，系统会自动进行解码并保存为 JSON 格式。

## 使用方法

1. 安装依赖:
   ```
   npm install
   ```

2. 启动服务器:
   ```
   npm start
   ```
   或使用 nodemon 实现热更新：
   ```
   npm run dev
   ```

3. 访问页面:
   ```
   http://localhost:3000
   ```

4. 手动下载/更新数据（可选）:
   ```
   node server/downloadServantData.js
   ```

## 技术栈

- Node.js
- Express
- 前端：HTML/CSS/JavaScript