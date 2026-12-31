# NetRoute

Windows 原生多网卡 / 多路由 / 绑定网卡管理工具，使用 **长桥开源 [Native Shell (NSH)](https://github.com/longbridge/nsh)** 的 TSX 层开发原生 Win32 窗口（Direct2D + DirectWrite 渲染），共享一套 PowerShell 核心与 CLI，界面采用 iOS grouped / inset 设计语言。

功能对标 ipop、ForceBindIP、Proxifier、NetRouteView 等工具的能力面，但专注「多网卡出口管理」本身：枚举网卡、路由 CRUD、按网段/域名绑定出口、诊断与快照。

## 功能

- **仪表盘**：在线网卡、活动路由、绑定规则、默认出口一屏概览；默认 IPv4/IPv6 路由、网卡快照、CLI 速查。
- **网卡**：枚举全部物理/虚拟网卡（Wi-Fi / 以太网 / VPN / 虚拟网卡），展示接口索引、GUID、MAC、IPv4/IPv6、网关、DNS、DNS 后缀、IPv4/IPv6 接口 metric、链路速率与状态；**可设置接口跃点数**（IPv4 / IPv6 / 两者，支持 `AutomaticMetric` 自动跃点）与 **DNS 服务器 / 连接特定后缀**（`Set-DnsClientServerAddress` / `Set-DnsClient`）。
- **路由表**：IPv4 / IPv6 路由增删改查；**目标网段支持三种写法**：前缀长度 `10.20.0.0/16`、点分掩码 `10.20.0.0/255.255.0.0`、空格写法 `10.20.0.0 255.255.0.0`（统一规范化为 CIDR）；支持持久化（`PersistentStore`）、托管路由标记、路由 metric；新增/编辑默认路由有二次确认与警告；删除默认路由需确认。
- **路由锁定**：任意路由可一键锁定；锁定后禁止编辑/删除；后台 PowerShell 守护每 4 秒对账（缺失或 metric 漂移即重新应用），锁定失败/恢复会弹 Toast、系统通知和托盘提示；单实例互斥锁防重复守护；锁定/规则按 **接口 GUID + 别名** 解析当前 ifIndex，VPN 重建后仍能找回网卡。
- **绑定规则（有序规则引擎）**：列表顺序即优先级（可上移/下移），按顺序应用并记录命中次数、解析 IP、TTL；自动检测 CIDR 重叠 / 同域名冲突；应用是**事务性**的：任何一步失败会整体回滚并给出 diff（add / skip / rolled-back）；域名规则支持「刷新域名」与后台守护每 60 秒自动检测 DNS 变化并重建主机路由。
- **诊断**：目标 IP 命中路由查询（`Find-NetRoute`）、**默认路由竞争**（按「接口 metric + 路由 metric」排序标出当前生效者，一键禁用某网卡默认路由）、**连通性测试**（Ping / TCP 端口 / DNS 解析 / traceroute）、IPv4/IPv6 默认路由、DNS 配置、管理员权限、托管路由、规则与路由锁定状态；**导出 route 脚本 / CSV / JSON**、保存 / 恢复配置快照、**最近操作审计日志**。
- **托盘常驻**：关闭窗口最小化到系统托盘（`closeOnPress: false` + `Tray`）；托盘菜单含显示/隐藏主窗口、锁定状态、立即重新锁定、开机自启、检查更新、退出；点击托盘图标恢复主窗口。
- **自动更新**：使用 NSH 内置 `nsh/updater`（`promptForUpdate`），启动静默检查 + 侧栏「检查更新」按钮；更新源配置在 `nsh.json` 的 `"updater": { "github": "jstdlee/netroute" }`（**请改成你的实际仓库**，并在 Release 中用 `nsh update-manifest` 生成 `latest.json`）。
- **CLI**：`scripts/netroute.cmd` / `scripts/netroute.ps1`，与 GUI 共用同一核心，全部命令支持 `-Json`。
- **iOS 风格 UI**：语义化主题 token（浅色/深色/跟随系统）、圆角分组卡片、分段控件、开关、原生对话框、Lucide 线性图标。

## 目录结构

```
netroute/
├─ App.tsx                 # NSH 入口：Window + 侧栏 + 页面路由
├─ nsh.json                # NSH 应用清单（窗口、主题、权限）
├─ theme.json              # iOS 风格语义主题 token（浅色/深色）
├─ src/
│  ├─ api.ts               # Windows → PowerShell 桥；非 Windows → 内存演示后端
│  ├─ store.ts             # 应用状态与操作（signal / computed）
│  ├─ core-script.ts       # 由 scripts/netroute.ps1 生成（scripts/embed-core.py）
│  ├─ types.ts             # 共享数据类型
│  ├─ ui/                  # 应用自有组件层（Button/Field/Select/Segmented/Dialog/…）
│  ├─ components/          # Sidebar / TopBar / ToastHost
│  └─ pages/               # Dashboard / Adapters / Routes / Rules / Diagnose
├─ scripts/
│  ├─ netroute.ps1         # 共享核心 + CLI（Windows PowerShell / PowerShell 7 均可）
│  ├─ netroute.cmd         # CLI 包装脚本
│  └─ embed-core.py        # 重新生成 src/core-script.ts
├─ docs/
│  ├─ DESIGN.md            # 设计系统、动效清单、验收记录
│  └─ screenshots/         # Web 预览截图（浅色/深色/各页面）
├─ App.test.tsx            # NSH 无头 UI 测试（6 条）
└─ README.md
```

## 环境要求

- **运行**：Windows 10 1809+ 或 Windows 11；优先用 `powershell.exe`，缺失时自动回退 `pwsh.exe`（不再要求特定 PowerShell 版本）；修改路由/规则需要管理员权限。
- **构建 / 开发**：
  - Windows：安装 NSH CLI（PowerShell：`irm https://nsh.dev/install.ps1 | iex`），然后在项目目录运行 `nsh run` / `nsh package --target windows`。
  - Linux / macOS 预览：安装 NSH CLI（`curl -fsSL https://nsh.dev/install.sh | sh`），运行 `nsh run . --target web`（或 `--target linux`），此时没有 Windows 路由 API，应用自动进入**演示模式**（内置示例网卡/路由/规则，可完整体验 UI 与增删改查流程）。
  - **Windows 打包需要在 Windows 上进行**：NSH 的 Linux 发行版不带 `nsh-windows-app.exe` 运行时，Linux 上执行 `nsh package --target windows` 会报 `nsh-windows-app for windows not found`。在 Windows 上执行 `nsh package --target windows` 会生成 `.nsh\out\NetRoute\NetRoute.exe`、`.zip` 与 Inno Setup 脚本（安装了 Inno Setup 6 时同时生成 `NetRoute-setup.exe`）。

## 快速开始（Windows）

```powershell
# 1. 安装 NSH CLI（已安装可跳过）
irm https://nsh.dev/install.ps1 | iex

# 2. 进入项目目录，开发模式运行（默认 Windows 目标）
cd netroute
nsh run

# 3. 打包（生成可执行文件与安装脚本）
nsh package --target windows
# 产物在 .nsh\out\NetRoute\ ；安装 Inno Setup 6 后还会生成 NetRoute-setup.exe

# 4. 以管理员身份运行（修改路由 / 应用规则必需）
Start-Process .nsh\out\NetRoute\NetRoute.exe -Verb RunAs
```

> 只读浏览（仪表盘、网卡、路由表、诊断查询）普通权限即可；新增/修改/删除路由、应用/清除规则、恢复快照需要管理员权限，非管理员时 PowerShell 核心会返回明确的错误提示。

## CLI 用法

CLI 与 GUI 共用 `scripts/netroute.ps1`。在 `scripts` 目录下运行 `netroute.cmd`，或直接调用 PowerShell：

```powershell
# 网卡
.\netroute.cmd adapters --json
.\netroute.cmd adapters --action set-metric --interface-index 12 --family IPv4 --metric 10 --json
.\netroute.cmd adapters --action set-metric --interface-index 12 --family Both --automatic 1 --json

# 路由表（目标支持 /16、/255.255.0.0、10.20.0.0 255.255.0.0）
.\netroute.cmd routes list --json
.\netroute.cmd routes add --destination 10.20.0.0/16 --interface-index 7 --next-hop 10.0.0.1 --metric 15 --persistent 1 --json
.\netroute.cmd routes add --destination "10.21.0.0 255.255.0.0" --interface-index 7 --next-hop 10.0.0.1 --metric 15 --json
.\netroute.cmd routes update --destination 10.21.0.0/16 --interface-index 7 --next-hop 10.0.0.1 --metric 12 --old-destination 10.20.0.0/16 --old-interface-index 7 --old-next-hop 10.0.0.1 --json
.\netroute.cmd routes delete --destination 10.20.0.0/16 --interface-index 7 --next-hop 10.0.0.1 --json
.\netroute.cmd routes snapshot --json
.\netroute.cmd routes restore --json
.\netroute.cmd routes export --path C:\temp\netroute-export.json --json
.\netroute.cmd routes import --path C:\temp\netroute-export.json --json

# 绑定规则
.\netroute.cmd rules list --json
.\netroute.cmd rules add --name "OpenAI via Tailscale" --match-type domain --match api.openai.com --interface-index 23 --json
.\netroute.cmd rules add --name "公司内网走有线" --match-type cidr --match 10.20.0.0/16 --interface-index 7 --next-hop 10.0.0.1 --metric 10 --json
.\netroute.cmd rules toggle --id r1a2b3c4 --json
.\netroute.cmd rules apply --json
.\netroute.cmd rules clear --json
.\netroute.cmd rules delete --id r1a2b3c4 --json

# 规则优先级 / 刷新 / 事务应用
.\netroute.cmd rules reorder --id r1a2b3c4 --direction up --json
.\netroute.cmd rules refresh --json
.\netroute.cmd rules apply --json     # 返回 success / rolledBack / diff / errors

# 网卡 DNS 与后缀
.\netroute.cmd adapters --action set-dns --interface-index 12 --dns "1.1.1.1,8.8.8.8" --suffix corp.local --json

# 导出 route 脚本 / CSV / JSON
.\netroute.cmd routes export --format script --json
.\netroute.cmd routes export --format csv --json

# 连通性测试与审计
.\netroute.cmd nettest --action ping --target 1.1.1.1 --json
.\netroute.cmd nettest --action port --target 1.1.1.1 --port 443 --json
.\netroute.cmd nettest --action dns --target api.openai.com --json
.\netroute.cmd nettest --action traceroute --target 1.1.1.1 --json
.\netroute.cmd audit --limit 20 --json

# 路由锁定
.\netroute.cmd lock list --json
.\netroute.cmd lock add --destination 10.20.0.0/16 --interface-index 7 --next-hop 10.0.0.1 --metric 15 --persistent 1 --json
.\netroute.cmd lock remove --destination 10.20.0.0/16 --interface-index 7 --next-hop 10.0.0.1 --json
.\netroute.cmd lock reconcile --json
.\netroute.cmd lock watch --interval 4 --json     # 常驻守护：每行输出一个 JSON 事件（relocked/error/recovered/heartbeat）

# 诊断
.\netroute.cmd diagnose --json
.\netroute.cmd diagnose --target 1.1.1.1 --json
```

也可以直接调用脚本：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\netroute.ps1 -Command routes -Action add -Destination 10.20.0.0/16 -InterfaceIndex 7 -NextHop 10.0.0.1 -Metric 15 -Persistent 1 -Json
```

所有命令返回 `{ "ok": true, ... }` 或 `{ "ok": false, "error": "..." }`；失败时退出码非 0。`-StateDir` 可指定状态目录（默认 `%LOCALAPPDATA%\NetRoute`，GUI 调用时传入应用数据目录）。

## 实现说明与安全边界

- **路由 CRUD**：PowerShell 核心使用 `New-NetRoute` / `Remove-NetRoute`（`ActiveStore`；持久化使用 `PersistentStore`），失败时回退到 `route.exe -p add/delete`（IPv4）与 `netsh interface ipv6 add/delete route`（IPv6）。GUI 通过 NSH `process.run` 以 `-File <dataDir>\netroute.ps1 ... -Json` 调用，GUI 启动时把内嵌的 `CORE_SCRIPT` 写入应用数据目录，避免依赖开发服务器文件路径。
- **只删自己的路由**：核心在 `netroute-state.json` 的 `managedRoutes` 记录由 NetRoute 创建的路由；规则删除 / 清除只移除规则 `applied` 列表中的托管路由，不碰系统原有路由、DHCP/RA/VPN 路由。
- **默认路由保护**：删除 `0.0.0.0/0` 或 `::/0` 需要 `-Force`；GUI 会弹出系统 AlertDialog 二次确认并给出断网警告。
- **绑定网卡的实际含义**：本工具通过「按目标前缀加路由」实现出口网卡绑定（网段直接加路由；域名解析后加 `/32`、`/128` 主机路由）。**不包含** ForceBindIP 式 DLL 注入、WFP 驱动或按进程强制绑定——那需要驱动签名/注入技术，风险与复杂度都更高。若需要按进程绑定，建议配合代理或 WFP 方案。
- **域名规则**：CDN 域名可能有多个 IP 且会变化；修改 DNS 或 CDN 轮换后重新点击「应用规则」即可刷新主机路由。IPv6 双栈会同时解析 A/AAAA。
- **快照**：`routes snapshot` 保存当前活动路由表 + 规则 + 托管路由到 `snapshot-YYYYMMDD-HHmmss.json`；`restore` 只补回缺失的非默认路由并恢复规则，不会删除额外路由。
- **Web / Linux 演示模式**：`src/api.ts` 在非 Windows 平台使用内存示例数据（4 张网卡、5 条路由、3 条规则），增删改查、规则应用（内置示例域名解析表）、诊断查询均可在浏览器里完整体验；不会调用系统命令。
- **权限**：`nsh.json` 授予 `process.execute`（`powershell.exe` / `powershell` / `pwsh.exe` / `pwsh`）、`${dataDir}` 读写、`application`（托盘/退出/开机自启）、`notifications`（系统通知）、`windows`（主窗口）；没有 `network` 外网访问权限（更新由 NSH updater 走自己的源）。

## 路由锁定 / 托盘 / 自动更新实现说明

- **锁定状态**：`netroute-state.json` 增加 `lockedRoutes`（key / destination / nextHop / interfaceIndex / metric / persistent / family / lastResult / lastError / lastCheckedAt）与 `lockStatus`。锁定后 `routes delete/update` 会拒绝操作，提示先解锁；规则清理也不会删掉锁定路由。
- **对账逻辑（`lock reconcile`）**：逐条读取 `Get-NetRoute`，缺失或 `RouteMetric` 漂移就调用 `Add-RouteInternal` 重加（metric 漂移先尝试 `Set-NetRoute`）；失败写入 `lastError` 并汇总 `errors`，不碰非锁定路由。
- **常驻守护（`lock watch -Interval 4`）**：每 4 秒对账一次，stdout 每行一个 JSON 事件：`started / relocked / error / recovered / heartbeat / stopped`；同一路由错误只报首次，恢复时报一次 `recovered`；30 秒一次 heartbeat；用 `Local\NetRouteLockWatcher` 互斥锁保证单实例。GUI 在 Windows 上通过 `process.spawn(..., { lines: true })` 启动它；失败/恢复同时触发 Toast、系统通知（`Notifications.show`）与托盘 tooltip/菜单状态；守护意外退出 5 秒后自动重启。
- **托盘**：`nsh.json` 设置 `window.closeOnPress: false`，`App.tsx` 监听 `closePress` 调 `Window.get("main")?.hide()`；`Tray.set` 菜单含显示/隐藏窗口、锁定状态、立即重新锁定、开机自启（`Application.setLaunchAtLogin`）、检查更新、退出。需要 `capabilities.application: true`。
- **通知**：需要 `capabilities.notifications: true`；Windows 上 `Notifications.show` 走系统 Toast（用户关闭该应用通知则静默失败，不影响 Toast 与托盘提示）。
- **自动更新**：`nsh.json` 的 `"updater"` 配置源；启动时 `checkUpdates(true)` 静默检查，侧栏「检查更新」调用 `promptForUpdate()`。**当前 `github` 填的是占位 `jstdlee/netroute`**，请改成你的真实仓库，并在 Release 里上传 `nsh update-manifest` 生成的 `latest.json` 与安装包；否则检查更新会失败/无更新（静默检查不打扰）。

## 权限与一键提权

- NetRoute 默认以普通用户权限运行：只读查询（网卡/路由/诊断/审计/快照/导出）和规则配置编辑不需要管理员。
- 需要管理员的写操作（路由增删改、规则 apply/refresh/clear、锁定/解锁/重锁、接口 metric/DNS、恢复快照）在 PowerShell 核心返回 `ADMIN_REQUIRED:` 时，GUI 不直接报错，而是弹出「需要管理员权限」对话框。
- 点「以管理员身份执行」：**单次操作提权，不重启应用**。GUI 先删掉旧的 `<dataDir>/elevated-result.json`，然后用 `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList "…"` 以管理员身份运行**同一条**核心命令（`-NoProfile -NonInteractive -ExecutionPolicy Bypass -File '<netroute.ps1>' … -StateDir '<dataDir>' -ResultFile '<elevated-result.json>' -Json`；`-Flag` 保持裸写——PowerShell 不会把带引号的 `'-Name'` 当作参数名，只会当作位置参数；每个取值单引号包裹并把内部单引号翻倍，内部双引号翻倍以适应外层双引号字符串）。核心的 `Emit` / `Fail` 在 `-ResultFile` 存在时把同一份 JSON（UTF-8 无 BOM）写进该文件；GUI 读回后用与普通调用完全相同的解析逻辑处理（`ADMIN_REQUIRED:` → 仍缺权限；`ok:false` → 抛出 message），再按操作类型刷新数据并弹提示（`rules.apply` 更新 diff，`lock.*` 刷新锁定状态，`rules.clear` / `snapshot.restore` 提示数量）。UAC 被取消时提示「已取消管理员授权」。
- CLI（`netroute.cmd` / `netroute.ps1`）仍然要求从管理员终端运行；一键提权只在 GUI 中提供。
- 演示模式（Web/非 Windows）没有真实 UAC：添加 `192.0.2.0/24` 会模拟 `ADMIN_REQUIRED`，点提权按钮后演示后端把同一条核心 CLI 参数交给内置的演示分发器执行并返回同样的 JSON，方便测试整条链路。

## 规则引擎 / 事务 / 持久化 / 导出实现说明

- **有序规则引擎**：`state.rules` 数组顺序即优先级（`#1` 最优先）。`rules reorder -Id -Direction up|down` 交换位置；应用时第 `i` 条规则的实际路由 metric = `规则 metric + i`，同目标同网卡被更高优先级规则占用时跳过并在 diff 里标记 `skip`。`Get-RuleConflicts` / `detectRuleConflicts` 对 CIDR 重叠（IPv4 按前缀掩码、IPv6 按同地址）和重复域名给出冲突提示（不阻断应用）。
- **事务性 apply**：`Invoke-RuleApplyTransaction` 先快照规则与 managedRoutes；逐条应用；任何错误 → 删除本次新增路由、恢复规则 `applied`/`hits`/解析字段与托管路由，diff 中 `add` 改为 `rolled-back`，返回 `success:false, rolledBack:true`；GUI 弹错误 Toast + 系统通知。
- **GUID 持久化**：规则/锁定记录保存 `interfaceGuid` + `interfaceAlias`；应用/对账/刷新时 `Resolve-InterfaceIndex` 先按 GUID 查 `Get-NetAdapter -InterfaceGuid`，再按别名，最后才回退旧 ifIndex，并回写最新 ifIndex。
- **域名 TTL 与自动刷新**：`Resolve-DomainRecords` 取 `Resolve-DnsName` 的 A/AAAA 与最小 TTL；`rules refresh` 对比新旧 IP 集合，变化时移除旧托管路由、添加新主机路由并更新 `resolvedIps/lastTtl`；`lock watch` 每 15 个周期（约 60 秒）自动刷新启用的域名规则，输出 `rule-refreshed` 事件。
- **导出**：`routes export -Format script|csv|json` 分别生成 `route -p add` / `netsh interface ipv6 add route` 脚本、带表头 CSV、含 rules/managed/locked 的 JSON。
- **审计**：所有写操作（路由/网卡/规则/锁定）追加 JSONL 到 `<StateDir>/audit.log`，每行含 `at / action / detail / admin`，以及 `command`（等价 CLI 命令，如 `netroute.cmd routes add -Destination 10.20.0.0/16 -InterfaceIndex 7 -NextHop 10.0.0.1 -Metric 15 -Persistent 0`）与 `steps`（本次实际执行的 Windows 命令，如 `New-NetRoute -DestinationPrefix … -PolicyStore ActiveStore`、`route.exe add … metric 15 if 7`、`Set-NetIPInterface -InterfaceIndex 7 -AddressFamily IPv4 -AutomaticMetric Disabled -InterfaceMetric 5`）。`audit -Limit N` 返回最近 N 条；GUI 诊断页「最近操作」是表格（时间 / 操作 / 概要 / 权限），每行「详情」弹窗显示完整命令与编号步骤，读取最近 50 条、最多显示 20 行。
- **规则编辑（`rules update`）**：按 `-Id` 定位规则，校验 `-MatchType cidr|domain`、CIDR 合法性、`-InterfaceIndex` 与 metric；管理员身份下先尽力删除该规则已下发的托管路由并清空 `applied`，再更新字段（保留 `id / enabled / hits / createdAt`），审计记为 `rules.update`。因为托管路由被清除，编辑后需要重新点「应用规则」。
- **规则测试（`rules test -Target <域名或IP>`）**：只读、不需要管理员。返回 `target / isDomain / resolvedIps（ip + ttl）/ matched（按优先级第一条命中的启用规则）/ matches / ipRoutes（每个 IP 在路由表中最长前缀命中的 destination / interfaceIndex / interfaceAlias / nextHop / metric / protocol）/ effective`（命中规则且每个解析 IP 的生效路由都指向该规则网卡）。域名规则匹配同名或子域（`target` 以 `.` + `match` 结尾）；IP 目标时域名规则按 `rule.resolvedIps` 命中；CIDR 规则支持 IPv4 与 IPv6。
- **删除幂等**：`rules delete` 在 id 不在状态文件里时返回 `ok:true, removedRoutes:0, missing:true`（不再 Fail），Id 会先 `Trim()`；GUI 无论成功失败都会重新加载，不会留下已删除的规则。
- **状态文件并发**：`lock watch` 只在本次 tick 真的有变化时才写状态，并且先重新读取状态文件，再只合并它自己负责的部分（它碰过的 `lockedRoutes` 条目、`lockStatus`，以及域名刷新涉及的规则的 `applied / resolvedIps / lastTtl / lastResolvedAt`），不会覆盖 GUI 同时进行的规则/路由写入。GUI 的每次核心调用（含提权与守护进程）都带 `-StateDir <dataDir>`，保证提权与普通运行读写同一个状态文件。
- **连通性测试**：`nettest -Action ping|port|dns|traceroute -Target -Port`，分别使用 `Test-Connection`、`Test-NetConnection -InformationLevel Quiet`、`Resolve-DnsName`、`tracert.exe`。

## 竞品调研后仍缺的功能（P0/P1/P2）

本轮已补：接口 metric / 自动跃点、netmask 三种写法、路由锁定 + 变更重锁 + 失败告警、托盘常驻、开机自启、NSH 内置自动更新、有序规则引擎（优先级/命中/冲突）、事务性 apply + 回滚 diff、GUID 持久化、多默认路由冲突可视化、DNS/后缀设置、连通性诊断、审计日志、导出脚本/CSV、域名 TTL 与自动刷新。

仍缺（按调研分级，供后续排期）：
- **P1**：按进程绑定（ForceBindIP 注入或 WFP，需明示局限）；DHCP/静态 IP 与单网卡多 IP；Profile 档案 + SSID/网关指纹自动切换。
- **P2**：弱主机模型开关、IPv6 优先/双栈开关、MAC/MTU/VLAN、规则模板分享、代码签名。

## 测试与验证

```bash
cd netroute
nsh check          # TypeScript 类型检查（通过）
nsh build          # 打包 TSX bundle（无警告）
nsh test --coverage # 28 条无头 UI 测试 + LCOV 覆盖率
```

- 无头测试覆盖（28 条）：仪表盘数据展示、路由列表与新增、非法网段校验、点分掩码 / 空格写法、路由锁定/解锁、接口 metric 编辑、域名规则新增 + 应用生成 `/32` 路由、诊断命中查询、外观切换、规则冲突检测与优先级调整、网卡 DNS/后缀编辑、默认路由竞争 + 连通性测试 + 导出 + 审计。
- PowerShell 核心自测：`powershell -File scripts/netroute.ps1 -Command selftest -Json`（23 条：CIDR 三种写法、IPv6、掩码换算、IPv4 位运算、CIDR 重叠/域名冲突/多冲突/无冲突），已在 PowerShell 7.7.1 实测 `23/23 passed`。
- Windows 只读冒烟：`powershell -File scripts/netroute.ps1 -Command smoke -Json`（真实 `Get-NetAdapter`、`Get-NetRoute`、默认路由、lock list、audit、loopback ping），由 Windows CI 运行。

### CI / 发布（GitHub Actions）

仓库内置两个工作流：
- `.github/workflows/ci.yml`：push main / PR / 手动触发。`windows-latest` 跑 NSH 安装 → `nsh check/build/test`（`NETROUTE_FORCE_DEMO=1` 走演示后端，避免动 runner 网络）→ PowerShell `selftest` → 真实 API 只读 `smoke` → `nsh package --target windows` 并上传产物；`ubuntu-latest` 跑 NSH check/build/test + PowerShell 语法解析。
- `.github/workflows/release.yml`：推送 `v*` tag 触发。校验 tag 与 `nsh.json` version 一致 → 跑测试与 selftest/smoke → `nsh package --target windows` → `nsh update-manifest` 生成 `latest.json` → `gh release create` 上传 `NetRoute-<version>-windows-x86_64.zip`、`latest.json`（有 Inno Setup 时加 `-setup.exe`）。

**测试覆盖边界**：CI 不执行真实路由增删/规则 apply/锁定重锁这类写操作（会改 runner 的网络配置，可能断网），这些需要在管理员 Windows 实机上验证；`selftest` + 只读 `smoke` + 28 条 UI 测试 + 打包验证覆盖了逻辑与只读路径。

**覆盖率**：UI/TS 侧 LCOV 行覆盖率 **75.1%**（987/1314 行，2026-12-30 实测），CI 的 Linux job 通过 `scripts/check-coverage.py` 强制 ≥75%，低于阈值直接失败。PowerShell 核心没有 LCOV 覆盖率：23 条 `selftest` 覆盖纯逻辑（CIDR/掩码/冲突），只读 `smoke` 覆盖真实 Windows API 查询；真实写路由/apply/锁定重锁仍需管理员 Windows 实机验证，整体 PowerShell 行覆盖率未宣称达到 75%。

**已发布**：仓库 [jstdlee/netroute](https://github.com/jstdlee/netroute)（MIT），`v1.0.0` 由 GitHub Actions 自动构建并发布到 [Releases](https://github.com/jstdlee/netroute/releases/tag/v1.0.0)，资产包含 `NetRoute-1.0.0-windows-x86_64.zip`、`NetRoute-setup.exe` 与 `latest.json`。后续发版只需打 tag：

```bash
git tag v1.0.1 && git push origin v1.0.1
gh run watch
```
- Web 预览（`nsh run . --target web --port 8790`）已用 Playwright 检查：无 console error、无横向溢出（1160×760），浅色/深色主题背景切换正常；截图见 `docs/screenshots/`。
- `scripts/netroute.ps1` 已用 PowerShell 7.7.1 Parser 做过语法解析（SYNTAX OK）；**未在真实 Windows 上执行过**（当前工作机为 Linux），首次在 Windows 上运行时请先用只读命令 `adapters`、`routes list`、`diagnose` 验证，再测试写操作。

## 参考

- [Native Shell (NSH)](https://github.com/longbridge/nsh) · [NSH 文档](https://nsh.dev)
- [IPOP (IP-over-P2P)](https://github.com/ipop-project/ipop) — 借鉴其声明式配置与网卡生命周期管理的思路；功能竞品参考 ForceBindIP、Proxifier、ProxyCap、NirSoft NetRouteView、Windows `New-NetRoute` / `netsh` / `route`。
- [Microsoft IP Helper API](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/) — `GetIpForwardTable2` / `CreateIpForwardEntry2` / `MIB_IPFORWARD_ROW2` 等底层语义参考（本项目通过 PowerShell NetTCPIP CIM cmdlet 落地）。
