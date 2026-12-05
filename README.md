# Noline Workspace

![CI](https://github.com/qine233/noline-blog/actions/workflows/ci.yml/badge.svg)

一个从零手写的工作台：**Node.js + Hono + SQLite**，核心是自研在线表格（公式引擎 + 版本管理 + 多人实时同步）。博客模块保留并冻结。除 `hono` 外，公式词法/语法/求值、模板引擎、Markdown 渲染、密码哈希、会话、实时通道、canvas 表格全部手写，没有 ORM、没有前端框架、没有打包器。

入口：`/app` 工作台 · `/app/sheets` 我的表格 · `/admin` 内容后台 · `/` 博客前台

## 技术栈

| 层 | 选型 |
| --- | --- |
| 语言 | TypeScript（服务端 + 浏览器共用一份内核） |
| 运行时 | Node.js ≥ 22（`node:sqlite`、`node:crypto`、`node:http`） |
| Web 框架 | Hono（唯一运行时依赖） |
| 表格渲染 | 原生 Canvas 2D + DOM 编辑浮层 |
| 实时 | SSE（`text/event-stream`）+ 操作（op）广播 |
| 版本 | gzip 快照 + 差异对比 + 非破坏式回滚 |
| 前端构建 | `tsc -p tsconfig.web.json` 输出原生 ESM，无打包 |

## 表格能力

| 模块 | 内容 |
| --- | --- |
| 公式内核 | 自写词法分析 → Pratt 语法分析 → AST → 依赖索引 → 记忆化求值；循环引用收敛为 `#CYCLE!` |
| 函数库 | 约 110 个 Excel 兼容函数：数学/统计/文本/逻辑/日期/查找（`SUMIFS`、`COUNTIF`、`VLOOKUP`、`INDEX`+`MATCH`、`XLOOKUP`、`TEXTJOIN`、`DATEDIF`、`EOMONTH` 等） |
| 引用 | 相对/绝对（`$A$1`）、区域（`A1:B9`）、整列整行（`A:A`、`1:3`）、跨标签页（`数据!A1:B9`）、数组常量 `{1,2;3,4}` |
| 结构 | 多标签页、合并单元格、冻结窗格、列宽行高拖拽、插入/删除行列（公式引用自动平移，区域端点自动扩展） |
| 格式 | 加粗/斜体/下划线、左右中对齐、垂直对齐、填充色、字色、自动换行、15 种数字/日期格式 |
| 编辑 | 公式栏、单元格编辑浮层、函数名自动补全、填充柄拖拽、`Ctrl+D/R` 填充（相对引用按位移修正） |
| 剪贴板 | `Ctrl+C/X/V` TSV 与 CSV 互转，跨表格/跨应用粘贴 |
| 撤销 | 本地 500 步撤销/重做，按 op 逆操作回滚 |
| 排序 | 按选区首列升/降序（保留公式与格式） |
| 数据 | CSV/TSV 导入（表单上传或粘贴）、CSV 导出（可选保留公式） |
| 版本管理 | 自动快照（90 秒节流）+ 手动命名版本 + 回滚生成新版本；任意两版本差异对比（新增/修改/删除 + 结构变更）；自动版本按 150 个滚动清理，命名版本永久保留 |
| 实时协作 | 同一表格多端同时编辑：本地先算先显示，服务端权威重算并回传校验值，其他端通过 SSE 即时收到 op；在线成员头像 + 协作选区带姓名描边 |
| 统计 | 选区实时显示格数/数值个数/合计/均值/文本/空值 |

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `↑↓←→` / `Shift+↑↓←→` | 移动 / 扩展选区 |
| 直接输入 / `Enter` / `F2` | 进入编辑（`Tab` 右移保持编辑、`Shift+Enter` 上移） |
| `Ctrl/⌘ + Z` / `Y`（或 `Shift+Z`） | 撤销 / 重做 |
| `Ctrl/⌘ + B / I / U` | 加粗 / 斜体 / 下划线 |
| `Ctrl/⌘ + D / R` | 向下 / 向右填充（公式相对引用自动修正） |
| `Ctrl/⌘ + S` | 立即存版本 |
| `Ctrl/⌘ + K` | 开关版本面板 |
| `Ctrl/⌘ + A` | 全选 |
| `Delete` / `Backspace` | 清除内容（保留格式） |

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/index.ts` | 服务端入口，`node:http` → Hono `Request` 桥接 |
| `src/db.ts` | SQLite 建表、迁移、查询封装 |
| `src/auth.ts` | scrypt 哈希、HMAC 签名会话 |
| `src/app-shell.ts` | 工作台页面外壳 |
| `src/sheets/a1.ts` | A1 地址与区域工具 |
| `src/sheets/doc.ts` | 表格文档模型、op 应用层、公式引用平移 |
| `src/sheets/formula/` | 词法 / 语法 / 求值 / 依赖图 / 函数库（浏览器共用同一份） |
| `src/sheets/format.ts` | 数字与日期格式化、Excel 日期序列 |
| `src/sheets/store.ts` | 表格与版本快照存储（gzip） |
| `src/sheets/service.ts` | 服务端权威：应用 op → 重算 → 落库 → 广播 |
| `src/sheets/live.ts` | SSE 房间、在线成员与协作选区 |
| `src/sheets/diff.ts` | 版本差异计算 |
| `src/sheets/csv.ts` | CSV/TSV 解析与导出 |
| `src/sheets/templates.ts` | 三个内置模板 |
| `src/routes/app.ts` | 工作台页面 + JSON API + SSE + 输入清洗 |
| `web/` | 浏览器端：canvas 网格、工具栏、版本面板 |
| `public/app.css` | 工作台样式 |
| `scripts/formula-check.ts` | 公式内核回归（98 项） |
| `scripts/sheets-api-check.mjs` | 表格 API/版本/实时端到端（36 项） |
| `themes/` `plugins/` `src/import/` `src/storage/` | 博客侧：主题、插件、Typecho 导入、图片存储 |

## 快速开始

| 步骤 | 命令 |
| --- | --- |
| 安装依赖 | `npm install` |
| 开发（热重载） | `npm run dev` |
| 构建（服务端 + 前端） | `npm run build` |
| 类型检查（两端） | `npm run typecheck` |
| 内核回归 | `npm run test:formula` |
| 端到端回归 | `node dist/index.js &` 然后 `node scripts/sheets-api-check.mjs` |
| 生产运行 | `npm start` |
| 首次使用 | 打开 `http://localhost:3000/admin/setup` 创建管理员，再进 `/app` |

## API

| 接口 | 说明 |
| --- | --- |
| `POST /app/api/sheets` | 新建表格（可带 `template`：`budget` / `tracker` / `kanban`） |
| `GET /app/api/sheets/:id` | 取文档与当前版本 |
| `POST /app/api/sheets/:id/ops` | 提交操作（服务端重算并返回权威值，冲突时 `stale`） |
| `GET /app/api/sheets/:id/revisions` | 版本列表 |
| `GET /app/api/sheets/:id/revisions/:rev` | 某版本快照 |
| `GET /app/api/sheets/:id/diff?from=REV` | 与当前版本差异 |
| `POST /app/api/sheets/:id/snapshot` | 命名版本 |
| `POST /app/api/sheets/:id/restore` | 回滚（当前内容先存成一个版本） |
| `GET /app/api/sheets/:id/events` | SSE：`hello` / `ops` / `presence` / `snapshot` / `revision` |
| `POST /app/api/sheets/:id/cursor` | 上报协作选区 |
| `GET /app/api/sheets/:id/export.csv` | 导出（`formulas=1` 保留公式） |
| `POST /app/sheets/import` | 表单上传 CSV/TSV 建表 |

## 部署

| 方式 | 命令 |
| --- | --- |
| 本地生产 | `npm ci && npm run build && npm start` |
| Docker 构建 | `docker build -t noline-blog .` |
| Docker 运行 | `docker run -d -p 3000:3000 -v "$PWD/data":/app/data --name noline-blog noline-blog` |
| 数据持久化 | 挂载 `/app/data`（SQLite、会话密钥都在这里） |
| SSE 反代 | Nginx 需 `proxy_buffering off;` 与足够 `proxy_read_timeout` |
| 端口 | 环境变量 `PORT`，默认 `3000` |

## 博客模块（已冻结）

| 模块 | 内容 |
| --- | --- |
| 内容 | 文章、Markdown、分类、标签、封面、阅读数、评论 |
| 前台 | 分页、搜索、分类过滤、TOC、上一篇/下一篇、相关文章、图片灯箱、RSS |
| 主题 | 目录即主题、后台切换、每主题配置项、暗色模式（`default` / `minimal` / `noline`） |
| 插件 | 目录即插件、钩子注入、生命周期事件、扩展路由 |
| 迁移 | 导入 Typecho `.bin`（JSON/gzip）或 `mysqldump` `.sql` |
| 图片 | 上传到 OneDrive / Cloudreve（v3/v4），编辑器插入 |

## 许可

MIT
