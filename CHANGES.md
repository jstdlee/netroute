# NetRoute v1.1.0

## 界面（紧凑桌面化）

- 主题从 iOS 风格改为桌面密度：卡片圆角 20→12px、控件 12→8px、卡片阴影收成单层；侧栏 240→192px，导航行高 40→32px；页面标题 2xl→lg，内容区留白 24→16px，卡片内边距 16→12px；路由表行高 72→48px；仪表盘去掉顶部大横幅，统计卡缩小一号。
- 新增应用菜单与键盘快捷键：Ctrl/Cmd+1–5 切换页面，Ctrl/Cmd+R 刷新。
- 交互反馈：按钮 / 可点击卡片 / 列表行加上 hover 与 active 过渡。

## 性能

- **`snapshot` 核心命令**：一次 PowerShell 调用返回网卡、路由、路由历史、规则、锁定状态、审计与健康检查，界面刷新从 7 个 PowerShell 进程降为 1 个。
- **常驻 PowerShell 宿主**（`-Command serve`）：stdin/stdout 逐行 JSON 协议，CIM 模块只导入一次，后续命令几十毫秒返回；宿主退出时自动回退到一次性调用。
- 写操作与规则应用的结果解析路径保持不变，提权（UAC）路径仍是一次性调用。

## 修复

- 域名规则的自动刷新不再依赖「锁定路由」：只要有启用的域名规则就会启动守护进程（之前没有锁定路由时守护不启动，域名规则不会自动刷新）。
- 域名刷新重建主机路由时 metric 加上规则优先级序号，与「应用规则」时的取值一致。

## 测试

- UI 无头测试 40 → 45 条（新增：参数→宿主请求映射、宿主应答解析、ASCII 编码往返、demo snapshot 与逐项调用一致、经 snapshot 刷新界面），行覆盖率 76.1%（1373/1804，CI 门禁 ≥75%）。

# NetRoute v1.0.6

## 新增

- **路由表排序**：路由表工具栏新增排序下拉（默认 / 目标网段 / 网卡 / metric / 下一跳）与升序 / 降序切换，筛选后的列表按所选字段排序（默认保持原有顺序）。
- **路由启停开关**：每条活动路由左侧新增 Switch。停用会把该路由从系统路由表移除，但记录留在「路由历史」里，可随时重新启用；已锁定的路由需先解锁；默认路由（0.0.0.0/0、::/0）停用前二次确认并提示可能断网。
- **路由历史**：状态文件新增 `routeHistory`（按 `目标|接口|下一跳` 去重），通过 NetRoute 新增 / 修改的路由自动进入历史；核心新增 `routes disable`、`routes enable -Id`、`routes history`、`routes forget -Id`，删除路由会同时从历史移除。路由表页底部新增「路由历史」卡片：目标 → 下一跳、网卡 (#if)、metric、持久化、状态（已启用 / 已停用）、创建时间，每条有启停 Switch 与删除按钮（删除 = 移除记录，启用中的会同时删掉活动路由）。

## 测试

- UI 无头测试 37 → 40 条（新增：排序切换、停用后进入历史并可重新启用、新增路由入历史并可移除），行覆盖率 78.1%（1337/1713，CI 门禁 ≥75%）。

# NetRoute v1.0.5

## 修复

- **一键提权**：改为「单次操作提权」，不再重启应用。`netroute.ps1` 新增 `-ResultFile`，`Emit` / `Fail` 在设置时把同一份 JSON（UTF-8 无 BOM）写入该文件；`api.runCoreElevated()` 写一个 `elevate-helper.ps1` 调 `Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden` 运行同一条核心命令（参数值用双引号包裹——PowerShell 的 `-File` 不认单引号路径），再读回结果文件按普通路径的规则解析并应用。删除了 `pending-action.json` / 进程重启 / 启动时重放的设计。UAC 被取消时提示「已取消管理员授权」。
- **删除规则提示 not found 且规则仍留在列表**：`rules delete` 改为幂等（id 不存在时 `ok:true, removedRoutes:0, missing:true`，并 `Trim()` Id）；`store.removeRule()` 无论成功失败都重新加载数据，若规则仍然存在则明确报错。
- **`lock watch` 覆盖 GUI 写入**：守护进程只在本次 tick 有实际变化时才写状态文件，并且先重新读取、只合并自己负责的字段（碰过的 `lockedRoutes` 条目、`lockStatus`，以及域名刷新涉及规则的 `applied / resolvedIps / lastTtl / lastResolvedAt`），不再把并发新增/删除的规则写回去。
- **状态文件路径不一致**：GUI 的每次核心调用（`runCore`、`runCoreElevated`、锁定守护进程）都带 `-StateDir <dataDir>`，提权与普通运行读写同一个状态文件。
- `-Suffix` / `-NextHop` 这类可选参数改为按脚本级 `$PSBoundParameters` 判断（函数内的 `$PSBoundParameters` 永远是空的，导致 Windows 上 DNS 后缀实际上从未下发）。

## 新增

- **规则可编辑**：`rules update -Id …`（校验 matchType / CIDR / InterfaceIndex / metric，管理员身份下先删除已下发托管路由并清空 `applied`，保留 id / enabled / hits / createdAt，审计 `rules.update`）；规则卡片新增编辑按钮与「编辑绑定规则」对话框，保存后提示托管路由已清除、需重新点「应用规则」。
- **规则测试模式**：只读 `rules test -Target <域名或 IP>`，返回解析到的 IP（含 TTL）、按优先级命中的规则、每个 IP 在路由表中的最长前缀命中路由，以及 `effective`（命中且生效路由都指向该规则网卡）。规则页新增「规则测试」面板：解析结果、命中规则或「没有规则命中」、每个 IP 的网卡 / 下一跳 / 前缀，以及「已生效 / 规则命中但尚未应用（点「应用规则」）/ 没有规则命中」结论。规则卡片直接列出解析到的 IP 与最近解析时间。
- **最近操作可追溯**：审计行新增 `command`（等价 CLI 命令）与 `steps`（本次实际执行的 Windows 命令，来自 `Add-RouteInternal` / `Remove-RouteInternal` / 规则 apply+refresh / 网卡 metric+dns 的步骤日志）。诊断页「最近操作」改为表格（时间 / 操作 / 概要 / 权限），每行「详情」弹窗显示完整命令与编号步骤。

## 测试

- UI 无头测试 29 → 37 条（新增：规则编辑、规则测试面板（域名 / IPv4 网段 / 未命中 / 已生效）、审计详情弹窗、删除不存在的规则、提权 CLI 参数分发、提权参数行构造与结果解析），行覆盖率 78.6%（1235/1571，CI 门禁 ≥75%）。

# NetRoute v1.0.4

## 修复

- Windows 平台检测改为 `[System.Environment]::OSVersion.Platform -eq Win32NT`（并保留 `$env:OS` / `$env:WINDIR` 兜底），不再因为 NSH 子进程环境缺少 `OS` 变量而在 Windows 上误报「NetRoute core runs on Windows only (Windows PowerShell 5.1+)」。
- 该错误提示里的 `(Windows PowerShell 5.1+)` 已删除，统一为 `NetRoute core runs on Windows only.`。

# NetRoute v1.0.3

## 修复

- 去掉 `netroute.ps1` 的 `#requires -Version 5.1` 版本门槛，不再因 PowerShell 版本检查直接报「需要 PowerShell 5.1 以上」；优先调用 `powershell.exe`，缺失时自动回退 `pwsh.exe`。
- 移除窗口最上方的 `NetRoute / 页面名` 导航 label（保留细拖拽条）。
- UI 无头测试 29 条，行覆盖率 75.0%（986/1314，CI 门禁 ≥75%）。

# NetRoute v1.0.2

## 新增

- **默认普通权限运行 + 一键提权**：写操作（增删改路由、应用/刷新/清除规则、锁定/重锁、接口 metric / DNS、恢复快照）遇到管理员权限要求时不再只报错，而是弹出「需要管理员权限」对话框；点「以管理员身份重新运行」后保存待执行动作、经 UAC 提权重启，并在新实例启动后自动重放这一次失败的操作（只重放一次）。
- 演示模式：添加 `192.0.2.0/24`（TEST-NET-1）会模拟需要管理员权限，用于体验提权流程。
- 路由页筛选/搜索工具栏在窄窗口下自动换行。

## 测试

- UI 无头测试 28 条，LCOV 行覆盖率 75.1%（987/1314），CI 强制 ≥75%。

# NetRoute v1.0.1

测试与 CI 加固版本（应用功能与 v1.0.0 相同，可直接覆盖安装）。

## 变更

- 无头 UI 测试 19 → 23 条：规则启停 / 重复网段被高优先级跳过 / 删除 / 清除托管、诊断快照保存恢复、导出 route 脚本、禁用默认路由、端口 / DNS / traceroute 测试分支、自动跃点数开关、默认路由确认取消
- 新增覆盖率门禁：`nsh test --coverage` 行覆盖率 **78.6%**（938/1193），CI 通过 `scripts/check-coverage.py` 强制 ≥75%
- 文档与 CI 工作流更新（Linux job 跑覆盖率检查）

# NetRoute v1.0.0

首个公开版本：用长桥 Native Shell（NSH）TSX 开发的 Windows 原生路由 / 多网卡管理工具，GUI 与 CLI 共用一套 PowerShell 核心。

## 功能

- 网卡枚举：物理/虚拟网卡、GUID、MAC、IPv4/IPv6、网关、DNS、DNS 后缀、接口 metric（IPv4/IPv6）
- 接口设置：接口跃点数（IPv4 / IPv6 / 两者，自动跃点）、DNS 服务器、连接特定 DNS 后缀
- 路由表：IPv4/IPv6 路由 CRUD；目标支持 `10.20.0.0/16`、`10.20.0.0/255.255.0.0`、`10.20.0.0 255.255.0.0` 三种写法；持久化路由；默认路由二次确认
- 路由锁定：一键锁定/解锁；后台守护每 4 秒对账，路由丢失或 metric 漂移自动重锁；失败/恢复弹 Toast、系统通知与托盘提示
- 绑定规则（有序规则引擎）：优先级上移/下移、命中计数、CIDR 重叠/同域名冲突检测；事务性 apply，失败整体回滚并给出 diff
- 域名规则：解析 A/AAAA、记录 TTL；手动刷新 + 守护每约 60 秒自动检测 DNS 变化并重建主机路由
- 接口 GUID 持久化：规则/锁定按 GUID + 别名解析当前 ifIndex，VPN 重建后仍能找回网卡
- 诊断：目标 IP 命中路由查询、默认路由竞争（总代价排序 + 当前生效 + 一键禁用）、连通性测试（Ping / 端口 / DNS / traceroute）、健康检查
- 配置：快照保存/恢复、导出 route 脚本 / CSV / JSON、最近操作审计日志
- 桌面集成：最小化到系统托盘、托盘菜单、开机自启、NSH 内置自动更新（`nsh/updater`）
- CLI：`scripts/netroute.cmd` / `scripts/netroute.ps1`，全部命令支持 `-Json`

## 测试与构建

- `nsh check` / `nsh build` / `nsh test`（23 条无头 UI 测试，行覆盖率 78.6%）
- Windows CI：PowerShell 核心 `selftest`（CIDR/掩码/冲突检测）+ 只读 `smoke`（真实 `Get-NetAdapter` / `Get-NetRoute` / loopback ping）
- Linux CI：NSH 类型检查、构建、UI 测试 + PowerShell 语法解析
- 发布由 GitHub Actions 在 `v*` tag 上构建：`nsh package --target windows` + `nsh update-manifest` 生成 `latest.json`

## 已知限制

- 按进程强制绑定（ForceBindIP / WFP）、DHCP/静态 IP、Profile 自动切换尚未实现
- 路由/规则写入需要管理员权限
- 自动更新源默认指向 `jstdlee/netroute`，需在 Release 中提供 `latest.json` 与 Windows 压缩包
