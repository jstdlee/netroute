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
