# NetRoute 设计规范（NSH Design Guides 落地）

## Design thesis

把 iOS「设置 / 分组列表」的平静、克制和高信息密度带到 Windows 原生桌面：**浅灰分组背景 + 白色圆角卡片 + 单一蓝色主操作**，重要数字用大号 semibold 展示，辅助信息退到 `muted-foreground`，危险操作只在确认弹窗里出现红色。桌面端使用紧凑控件（32–40pt 高），不做移动端底部导航。

目标平台：**Windows 桌面（主）**；Web / Linux 作为开发预览与演示模式（同一套桌面布局）。不面向手机/TUI。

## Design system

### 主题 token（`theme.json`）

所有颜色只从语义 token 取值，展示层不出现 hex / rgb / palette 类。

| 角色 | Light | Dark |
|---|---|---|
| `background` | `#F2F2F7` | `#000000` |
| `card` | `#FFFFFF` | `#1C1C1E` |
| `foreground` | `#1C1C1E` | `#F5F5F7` |
| `muted-foreground` | `#6C6C70` | `#98989D` |
| `primary` | `#0A84FF` | `#0A84FF` |
| `secondary` | `#E9E9EE` | `#2C2C2E` |
| `success` | `#248A3D` | `#30D158` |
| `warning` | `#C93400` | `#FF9F0A` |
| `destructive` | `#FF3B30` | `#FF453A` |
| `border` | `#D1D1D6` | `#38383A` |
| `field` | `#FFFFFF` | `#1C1C1E` |
| `primary-soft` / `success-soft` / `warning-soft` / `destructive-soft` / `info-soft` | 12–13% 语义色混合 | 20–22% 语义色混合 |
| `hover` / `selected` | 5% 前景 / 12% 主色 | 8% 前景 / 22% 主色 |

圆角：`--radius-card: 20px`（卡片/弹窗）、`--radius: 14px`（大块）、`--radius-control: 12px`（按钮/输入/分段控件）、`--radius-inset: 10px`（分段项/弹出项）。嵌套圆角按 `inner ≈ outer − gap` 选取。

字体：`font-sans` = Inter / Segoe UI Variable / Segoe UI；`font-mono` = SF Mono / Cascadia Code / Consolas，用于 IP、CIDR、metric、命令示例。字号只用 Tailwind 阶梯：`text-xs`(12) / `text-sm`(14) / `text-base`(16) / `text-lg`(18) / `text-2xl`(24)。

间距：Tailwind 4pt 阶梯；分组内 `gap-3`/`gap-4`，分组间 `gap-5`/`gap-6`；卡片内边距 `p-4`，弹窗 `p-5`。

图标：单一 Lucide 风格线性 SVG 家族，24 网格、1.8 描边，通过 `src/ui/Icon.tsx` 以 `tint-*` 语义色渲染；不使用字符或 emoji 当图标。

### `ui` 组件层（`src/ui/`）

| 组件 | 包装的 `nsh/base` | 变体 / 状态 |
|---|---|---|
| `Button` | `Button` | primary / secondary / ghost / outline / danger；sm / md；loading / disabled；press `active:opacity-80`、hover wash、focus-visible ring |
| `IconButton` | `Button` | ghost / secondary / danger / outline；sm / md；方形热区 |
| `Field` | `Input` | label + 控件 + help / error；monospace 选项 |
| `SearchInput` | `Input` | 搜索图标 + focus-within 边框/ring |
| `Select` | `Select` | 与 trigger 等宽的 popup；hover / focus / selected 状态 |
| `Segmented` | `ToggleGroup` + `Toggle` | 单选分段控件，`aria-pressed` 高亮 + `flex-1` 均分 |
| `Switch` | `Switch` | track + thumb 全量样式，checked 位移 |
| `Dialog` | `Dialog` | 标题 + 副标题 + 关闭按钮 + footer；原生 Escape / backdrop 关闭；`slide` 进场 |
| `Card` / `SectionTitle` | `View` | 圆角卡片 / 小节标题 |
| `Badge` / `Dot` | `View` | neutral / primary / success / warning / danger / info |
| `Empty` / `Spinner` | `View` | 空状态（图标 + 标题 + 说明 + 主按钮）/ 加载提示 |
| `Icon` | `Image` | Lucide SVG data URI，`tint-*` 语义色 |

页面只组合 `ui` 组件与 `View` / `Text` / `Scroll` / `List` 布局原语，不直接引用 `nsh/base` 控件（`Routes` / `Rules` 的删除确认使用系统 `AlertDialog.show`，`Sidebar` 导航行与 `ToastHost` 关闭按钮为带行为的基础按钮）。

## 页面结构

- **Shell**：左侧 240pt 固定侧栏（品牌 + 导航 + 运行模式 + 外观分段控件），右侧内容区（自绘隐藏标题栏 44pt 拖拽区 + 页面内容）。
- **Dashboard**：主色软底 hero 卡片（1 个主操作「管理路由」+ 1 个次操作「绑定规则」）→ 4 张统计卡（在线网卡 / 活动路由 / 绑定规则 / 默认出口）→ 默认路由 + 网卡快照 → 绑定规则预览 + CLI 速查。
- **Adapters**：全宽卡片列表，每张卡分「身份/状态」「地址与网关」「DNS 与跃点数」三块，等宽对齐。
- **Routes**：工具栏（地址族分段筛选 + 搜索 + 计数）→ 虚拟化 `List`（双行行项：目标 → 下一跳 + 徽标 / 网卡 · metric · 协议；行尾编辑、删除）→ 新增/编辑 `Dialog`。
- **Rules**：工具栏（规则统计 + 清除托管路由 + 应用规则）→ 规则卡片列表（Switch、名称、类型/启用/已应用徽标、匹配值 → 网卡、下一跳/metric/说明）→ 新增 `Dialog`。
- **Diagnose**：目标查询卡（输入 + 查询按钮 + 命中结果）→ 健康检查列表 + 快照/权限卡。

## Motion inventory

| 页面 | 状态变化 | 工具 | 时长 / 曲线 | 验证 |
|---|---|---|---|---|
| 全部 | 按钮 hover / pressed | `transition-colors` + `hover:` / `active:` | 原生状态样式，即时 | Web 预览无布局抖动（active opacity） |
| 侧栏 | 导航选中切换 | `transition-colors` + `bg-selected` / `text-primary` | 原生状态样式 | 测试 `nav-routes` / `nav-rules` 切换正常 |
| 分段控件 | 选项切换 | `ToggleGroup` + `Toggle`（`aria-pressed`） | 原生状态样式 | 测试筛选/外观切换正常 |
| 开关 | 开/关 | `Switch` track `transition-colors` + thumb `transition-transform` | 原生状态样式 | 规则启停测试通过 |
| 弹窗 | 打开 / 关闭 | `Dialog` 原生 `slide` 动画 | 原生 | 测试打开、保存、关闭通过；截图 04 |
| Toast | 出现 / 消失 | 4.5s 定时显示，条件渲染 | 即时出现 | 测试等待 Toast 文案通过 |
| 页面切换 | 侧栏切换页面 | 条件重建（`currentPage()`） | 即时 | 测试覆盖 5 个页面 |

说明：当前版本没有自定义关键帧动画或弹簧；所有动效来自 NSH 原生状态样式与 `Dialog` 自带过渡，并遵循系统减少动画设置（NSH 原生处理）。后续若加入列表入场 / 数字滚动，将在本节补充时长与曲线 token。

## 验收记录

已执行（2026-12-29，Linux 工作机 + NSH 0.11.1）：

- `nsh check`：通过，无类型错误。
- `nsh build`：通过，无 unknown class / capability 警告。
- `nsh test`：6/6 通过（仪表盘、路由新增、非法 CIDR 校验、规则新增+应用+主机路由、诊断查询、外观切换）。
- Web 预览（1160×760）：无 console error；`scrollWidth == clientWidth == 1160`、`scrollHeight == clientHeight == 760`；浅色 body `rgb(255,255,255)` / 深色 `rgb(0,0,0)` 主题切换生效；各页面截图已保存到 `docs/screenshots/`。
- `scripts/netroute.ps1`：PowerShell 7.7.1 Parser 解析 `SYNTAX OK`。
- 第三轮验证（2026-12-30，P0 + 轻量 P1 之后）：`nsh check` / `nsh build` 无警告；`nsh test` **19/19 通过**（CI 补齐后）；Web 预览 1160×760 无 console error、无横向溢出；视觉复审修复：规则工具栏按钮被长文案挤出 → 改为上下两行布局、优先级徽标与上移/下移按钮加强、TTL 未解析文案、诊断目标输入框 placeholder 截断、卡片阴影/边框加强。截图更新至 `docs/screenshots/`（含 `10-dns-dialog.png`、`11-diagnose-nettest.png`）。
- 视觉复审（2026-12-30）：通过 `magpie-vision` 看图工具 + 视觉模型 subagent（`fireworks-nexus/qwen3p8-max`）审查截图，发现并修复：① 路由弹窗贴在左上角 → `Dialog` 加 `margin: auto` 后居中（实测 x=340, y=45，480×671）；② 开关轨道对比度低 → 改用 `bg-muted-foreground/35` + 边框；③ 规则卡片底部「下一跳 / metric / 说明」列宽漂移 → 固定列宽（`w-48` / `w-16` / `flex-1`）；④ 深色模式次要文字与边框偏暗 → `muted-foreground #AEAEB2`、`border #48484A`、`input #5A5A5E`。
- 第二轮视觉复审（2026-12-30，新增 metric 弹窗 / 路由锁定 / 诊断锁定卡片后）：① 网卡页地址/网关/DNS 数值因 `Text flex-1` 被压成 0 宽而不可见 → 改为外层 `View flex-1 items-end` + `Text`；② 路由行操作图标视觉重量不统一 → 锁定改 ghost/secondary、删除改 ghost + hover 红底；③ 诊断页「守护未运行」与绿色「锁定正常」冲突 → 非演示模式且守护未运行时显示橙色「守护未运行」徽标与说明；④ metric 弹窗开关轨道加深。复审确认数值完整、弹窗居中、锁定卡片清晰、无截断/重叠/溢出。

### Apple 设计指导落地（2026-12-30 第二轮）

按 Apple Design（响应、直接操纵、可中断、材质与层次、字体、无障碍）落到 NSH 原生控件：

- **系统字体优先**：`font-sans` 改为 `system-ui, -apple-system, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI"`，不再优先 Inter；正文行高 1.5–1.625，大标题 `tracking-tight`。
- **即时反馈**：所有 Button / IconButton 使用 `transition` + `motion-safe:active:scale-95`（图标按钮 0.90）+ `active:opacity-90`，按下即缩放，遵循减少动画设置；导航行 `transition` + 选中 `bg-selected`。
- **材质与层次**：卡片 `bg-card` + `border-border/70` + 更清晰但不抢戏的 `shadow-card`（`0 1px 3px rgba(0,0,0,.08), 0 8px 22px rgba(0,0,0,.06)`）；弹窗仍为居中原生 Dialog + scrim；iOS 分组背景 `#F2F2F7` 与白色卡片对比明确。
- **简化而非极简**：主操作每屏一个（蓝底），次要操作 outline/ghost；规则优先级用 `#1/#2` 主色软底徽标，上移/下移给独立 outline 按钮，不再藏在细箭头里；空状态/错误/加载都有明确文案。
- **可预期与容错**：危险操作（删默认路由、禁用默认路由、清除托管、删除规则/路由）用系统 AlertDialog 二次确认；默认路由新增在提交前确认；应用失败整体回滚并显示 diff。
- **可访问性**：全部交互控件有 `accessibilityLabel`、键盘 focus-visible ring、disabled 态；图标不承担唯一语义（带文字或 aria label）；状态不依赖单一颜色（徽标 + 文案）。

### 新增 UI（2026-12-30）

- **接口跃点数弹窗**（网卡页滑杆按钮）：地址族分段（IPv4 / IPv6 / 两者）、自动跃点数开关、metric 输入（禁用态跟随自动开关）、说明与权限提示。
- **路由锁定**：路由行增加锁/解锁 `IconButton`，已锁定显示 warning 徽标并禁用编辑/删除；侧栏状态卡新增「路由锁定」行（未锁定 / 锁定中 N / 锁定失败）；诊断页新增「路由锁定」卡（锁定列表、最近检查、立即重新锁定、守护状态）。
- **托盘与更新**：托盘菜单项（显示/隐藏、锁定状态、立即重新锁定、开机自启、检查更新、退出）；侧栏底部版本号 +「检查更新」按钮。
- **规则优先级 / 冲突**：规则卡 `#1/#2` 主色徽标、上移/下移 outline 按钮、冲突徽标 + 顶部警告条、命中徽标、`TTL / 解析` 列、最近应用 diff 卡。
- **DNS 与后缀弹窗**：网卡卡头新增地球图标按钮；DNS 服务器（逗号/空格分隔，留空重置）+ 连接特定后缀。
- **诊断扩展**：默认路由竞争卡（总代价 = 路由 metric + 接口 metric，标「当前生效」+ 禁用按钮）、连通性测试卡（Ping / 端口 / DNS / 路由追踪 + 结果记录）、导出脚本/CSV、最近操作审计。
- 动效：新增开关轨道 `transition-colors`、按钮/导航 `transition` + 按压缩放（`motion-safe:active:scale-95`）、Dialog 原生 `slide`；无自定义关键帧。

未完成 / 需人工复核：

- 未在真实 Windows 10/11 上运行：`New-NetRoute` / `Remove-NetRoute` / `Find-NetRoute` / `Get-NetAdapter` 的真实返回与权限行为、管理员提权流程、Windows 打包（`nsh package --target windows`）需在 Windows 上验证。
- 未做移动端 / TUI 目标（本项目定位 Windows 桌面工具，Web/Linux 仅作演示预览）。
