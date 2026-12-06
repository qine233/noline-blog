| 直接输入 / `Enter` / `F2` / 双击 | 进入编辑（`Enter` 保留原内容；编辑器内 `Alt+Enter` 换行、`Ctrl/⌘+Enter` 原地提交、`Shift+Enter` 提交并上移） |
| `Tab` / `Shift+Tab` | 提交并右移 / 左移 |
| `Ctrl/⌘ + 方向键` | 跳到数据边缘（加 `Shift` 扩展选区）；`Ctrl/⌘+Home` 回 A1 |
# Noline Workspace

![CI](https://github.com/qine233/noline-blog/actions/workflows/ci.yml/badge.svg)

一个从零手写的工作台：**Node.js + Hono + SQLite**，核心是自研在线表格（公式引擎 + 版本管理 + 多人实时同步 + 列表式记录管理）。表格放在**前台**，未登录也能读公开表格。除 `hono` 外，公式词法/语法/求值、模板引擎、Markdown 渲染、密码哈希、会话、实时通道、canvas 表格全部手写，没有 ORM、没有前端框架、没有打包器。

入口：`/sheets` 表格（前台） · `/` 博客前台 · `/admin` 内容后台

## 技术栈

| 层 | 选型 |
| --- | --- |
| 语言 | TypeScript（服务端 + 浏览器共用一份内核） |
| 运行时 | Node.js ≥ 22（`node:sqlite`、`node:crypto`、`node:http`） |
| Web 框架 | Hono（唯一运行时依赖） |
| 表格渲染 | 原生 Canvas 2D + DOM 编辑浮层 |
| 实时 | SSE（`text/event-stream`）+ 操作（op）广播 |
| 版本 | gzip 快照 + 差异对比 + 非破坏式回滚 |
| 设计规范 | Apple HIG（`.qoder/skills/apple-design`，123 页原文随仓库打包） |
| 前端构建 | `tsc -p tsconfig.web.json` 输出原生 ESM，无打包 |

## 表格能力

| 模块 | 内容 |
| --- | --- |
| 公式内核 | 自写词法分析 → Pratt 语法分析 → AST → 依赖索引 → 记忆化求值；循环引用收敛为 `#CYCLE!` |
| 函数库 | 约 110 个 Excel 兼容函数：数学/统计/文本/逻辑/日期/查找（`SUMIFS`、`COUNTIF`、`VLOOKUP`、`INDEX`+`MATCH`、`XLOOKUP`、`TEXTJOIN`、`DATEDIF`、`EOMONTH` 等） |
| 引用 | 相对/绝对（`$A$1`）、区域（`A1:B9`）、整列整行（`A:A`、`1:3`）、跨标签页（`数据!A1:B9`）、数组常量 `{1,2;3,4}` |
| 结构 | 多标签页、合并单元格、冻结窗格、列宽行高拖拽、插入/删除行列（公式引用自动平移，区域端点自动扩展） |
| 格式 | 加粗/斜体/下划线、左右中对齐、垂直对齐、填充色、字色、自动换行、15 种数字/日期格式 |
| 编辑 | 公式栏、单元格编辑浮层、函数名自动补全、填充柄拖拽（选区四向填充、连格式复制、可撤销）、`Ctrl+D/R` 填充（相对引用按位移修正） |
| 列表视图 | 首行当字段、其余行当记录：卡片式列表 + 搜索 + 按字段排序 + 触底加载 + 记录表单（新增/编辑/删除），公式字段只读并显示原式；写回走同一套 op，版本与实时同步照常生效 |
| 剪贴板 | `Ctrl+C/X/V` TSV 与 CSV 互转，跨表格/跨应用粘贴 |
| 撤销 | 本地 500 步撤销/重做，按 op 逆操作回滚 |
| 排序 | 按选区首列升/降序（保留公式与格式） |
| 数据 | CSV/TSV 导入（表单上传或粘贴）、CSV 导出（可选保留公式） |
| 版本管理 | 自动快照（90 秒节流）+ 手动命名版本 + 回滚生成新版本；任意两版本差异对比（新增/修改/删除 + 结构变更）；自动版本按 150 个滚动清理，命名版本永久保留 |
| 实时协作 | 同一表格多端同时编辑：本地先算先显示，服务端权威重算并回传校验值，其他端通过 SSE 即时收到 op；在线成员头像 + 协作选区带姓名描边 |
| 可见性 | 每个表格 `私密` / `公开`：公开后无需登录即可阅读（只读渲染 + 无 JS 的静态表格兜底 + 匿名导出 CSV），编辑、版本历史、回滚仅作者可用 |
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
| 列表视图 `Enter` | 保存当前记录字段 |

## 设计（Noline 主题为基准 + Apple HIG 无障碍下限）

| 项 | 取值 |
| --- | --- |
| 单一设计系统 | `public/ui.css`：Noline 令牌 + 顶栏/按钮/输入/开关/表格；博客、`/sheets`、`/admin` 三个面共同加载，主题文件与 `sheets.css` 只加各自专属规则 |
| 强调色 | 跟随当前主题配置的 accent（Noline 默认 `#425aef`），以 `--accent-user` 内联注入，改主题即全站换色 |
| 字体 | 系统栈（macOS/iOS 上即 SF Pro），地址与数字用 SF Mono，`tabular-nums` |
| 字号阶梯 | 34 / 28 / 22 / 20 / 17 / 16 / 15 / 13 / 12 / 11 px（HIG iOS Large 档） |
| 字重 | 仅 400 / 600 / 700，不用细体与轻体 |
| 间距 | 4pt 基准：4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 |
| 圆角 | 6（chip）/ 10（控件）/ 14（卡片）/ 18（抽屉） |
| 颜色语义 | 蓝＝可点击，绿＝公开/新增，琥珀＝进行中/警告，红＝删除；一种颜色只有一个含义 |
| 对比度 | 正文 12.1:1，次要文字 8.9:1，最弱文字 5.1:1（HIG 门槛 4.5:1；Noline 原 `.50` 透明度为此提到 `.72`/`.54`） |
| 触控与键盘 | 桌面控件 ≥ 28px、触摸 ≥ 44px；焦点环 2px；纯键盘可完成全部操作 |
| 明暗 | `data-theme` + localStorage `noline-theme`，内联 bootstrap 防白闪；canvas 从 CSS 变量取色，切换即时重绘 |
| 动效 | 120–200ms ease-out，仅在状态变化处；`prefers-reduced-motion` 全部关闭 |
| 材质 | 实底 + 发丝分隔线，不做玻璃/模糊（顶栏沿用 Noline 自身的吸顶处理） |

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/index.ts` | 服务端入口，`node:http` → Hono `Request` 桥接 |
| `src/db.ts` | SQLite 建表、迁移、查询封装 |
| `src/auth.ts` | scrypt 哈希、HMAC 签名会话 |
| `src/render.ts` | 统一页面外壳：顶栏/页脚/主题色注入，博客与工作台共用 |
| `src/app-shell.ts` | 前台表格页面外壳（委托 `render.ts`） |
| `src/sheets/a1.ts` | A1 地址与区域工具 |
| `src/sheets/doc.ts` | 表格文档模型、op 应用层、公式引用平移 |
| `src/sheets/formula/` | 词法 / 语法 / 求值 / 依赖图 / 函数库（浏览器共用同一份） |
| `src/sheets/format.ts` | 数字与日期格式化、Excel 日期序列 |
| `src/sheets/store.ts` | 表格与版本快照存储（gzip）、可见性与权限判定 |
| `src/sheets/service.ts` | 服务端权威：应用 op → 重算 → 落库 → 广播 |
| `src/sheets/live.ts` | SSE 房间、在线成员与协作选区 |
| `src/sheets/diff.ts` | 版本差异计算 |
| `src/sheets/csv.ts` | CSV/TSV 解析与导出 |
| `src/sheets/templates.ts` | 三个内置模板 |
| `src/routes/sheets.ts` | 前台页面 + JSON API + SSE + 权限 + 输入清洗 |
| `web/sheets/grid.ts` | canvas 网格（取色自 CSS 变量，只读模式拒绝写入） |
| `web/sheets/list-view.ts` | 列表式记录管理视图 |
| `web/sheet.ts` | 表格页外壳：工具栏、版本面板、实时同步 |
| `web/list.ts` | 表格列表页：模板新建、公开开关、删除 |
| `public/ui.css` | 全站设计令牌、顶栏与控件（Noline 派生，三个面共用） |
| `public/ui.js` | 深浅色切换、搜索快捷键、软跳转进度条 |
| `public/sheets.css` | 表格面专属样式（网格、版本抽屉、记录视图） |
| `public/style.css` | 内容后台专属样式 |
| `scripts/formula-check.ts` | 公式内核回归（100 项） |
| `scripts/sheets-api-check.mjs` | 表格 API/版本/实时/可见性端到端（57 项） |
| `.qoder/skills/apple-design/` | Apple HIG 原文与评审流程（MIT，随仓库打包） |
| `themes/` `plugins/` `src/import/` `src/storage/` | 博客侧：主题、插件、Typecho 导入、图片存储 |

## 快速开始

| 步骤 | 命令 |
| --- | --- |
| 安装依赖 | `npm install` |
| 开发（热重载） | `npm run dev` |
| 构建（服务端 + 前端） | `npm run build` |
| 类型检查（两端） | `npm run typecheck` |
| 内核回归 | `npm run test:formula` |
| 端到端回归 | `npm run build && node dist/index.js &` 然后 `node scripts/sheets-api-check.mjs` |
| 生产运行 | `npm start` |
| 首次使用 | 打开 `http://localhost:3000/admin/setup` 创建管理员，再进 `/sheets` |

## API

| 接口 | 说明 |
| --- | --- |
| `GET /sheets/api/session` | 当前会话用户（未登录为 `null`） |
| `POST /sheets/api/sheets` | 新建表格（`template`：`budget` / `tracker` / `kanban`，`visibility`） |
| `GET /sheets/api/sheets/:id` | 取文档与当前版本，含 `canEdit` / `visibility` |
| `POST /sheets/api/sheets/:id/ops` | 提交操作（服务端重算并返回权威值，冲突时 `stale`） |
| `GET /sheets/api/sheets/:id/revisions` | 版本列表（仅作者） |
| `GET /sheets/api/sheets/:id/revisions/:rev` | 某版本快照（仅作者） |
| `GET /sheets/api/sheets/:id/diff?from=REV` | 与当前版本差异（仅作者） |
| `POST /sheets/api/sheets/:id/snapshot` | 命名版本 |
| `POST /sheets/api/sheets/:id/restore` | 回滚（当前内容先存成一个版本） |
| `POST /sheets/api/sheets/:id/visibility` | 切换 `public` / `private` |
| `POST /sheets/api/sheets/:id/rename` · `.../trash` | 重命名 · 删除 |
| `GET /sheets/api/sheets/:id/events` | SSE：`hello` / `ops` / `presence` / `snapshot` / `revision` / `visibility`（匿名可订阅公开表格） |
| `POST /sheets/api/sheets/:id/cursor` | 上报协作选区 |
| `GET /sheets/api/sheets/:id/export.csv` | 导出（`formulas=1` 保留公式） |
| `POST /sheets/import` | 表单上传 CSV/TSV 建表 |

页面路由：`/sheets` 列表（我的 / 公开） · `/sheets/:id` 表格与列表视图 · `/sheets/:id/history` · `/sheets/:id/compare/:rev`；`/app*` 旧链接 302 到前台。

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

MIT（`AGENTS.md` 记录设计与工程约束；`.qoder/skills/apple-design` 为 MIT，© Peilin Wu）
