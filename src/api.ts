import fs from "fs/promises";
import process from "process";
import { CORE_SCRIPT } from "./core-script";
import type {
  Adapter,
  ApplyDiff,
  ApplyResult,
  AuditEntry,
  BindRule,
  DoctorReport,
  DomainRefreshResult,
  LockReconcileResult,
  LockStatus,
  LockWatchEvent,
  LockedRoute,
  NettestResult,
  ResolvedRoute,
  RouteEntry,
  RouteInput,
  RuleInput,
} from "./types";
import { parseDestination } from "./netmask";

// NETROUTE_FORCE_DEMO=1 runs the UI tests on Windows CI against the in-memory demo backend
// instead of touching the runner's real network configuration.
const forceDemo = process.env.NETROUTE_FORCE_DEMO === "1";
export const isWindows = process.platform === "windows" && !forceDemo;
export const runtimeLabel = () =>
  isWindows ? "Windows 原生 · PowerShell 核心" : forceDemo ? "演示模式 · CI 测试" : "演示模式 · 非 Windows 预览";

export interface PendingAction {
  key: string;
  label: string;
  payload?: any;
}

export function isAdminRequiredError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "ADMIN_REQUIRED";
}

function adminRequiredError(): Error {
  const error = new Error("需要管理员权限") as Error & { code?: string };
  error.code = "ADMIN_REQUIRED";
  return error;
}

function pendingActionPath(): string | null {
  return process.dataDir ? `${process.dataDir}/pending-action.json` : null;
}

/** Reads and removes the action saved before an elevated relaunch. */
export async function takePendingAction(): Promise<PendingAction | null> {
  const file = pendingActionPath();
  if (!file) return null;
  try {
    const text = await fs.readFile(file, "utf8");
    try {
      await fs.unlink(file);
    } catch {}
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.key === "string" && typeof parsed.label === "string") {
      return parsed as PendingAction;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Saves the pending action and relaunches the packaged app elevated (UAC).
 * Demo mode simulates a successful elevation instead of launching a process.
 */
export async function relaunchElevated(pending: PendingAction): Promise<"relaunched" | "demo"> {
  if (!isWindows) {
    demoAdmin = true;
    return "demo";
  }
  const file = pendingActionPath();
  if (!file) throw new Error("无法写入待执行动作文件（dataDir 不可用）");
  await fs.writeFile(file, JSON.stringify(pending));
  const script = [
    "$ErrorActionPreference='Stop';",
    "$me = Get-CimInstance Win32_Process -Filter \"ProcessId=$PID\";",
    "$parent = Get-CimInstance Win32_Process -Filter \"ProcessId=$($me.ParentProcessId)\";",
    "if (-not $parent) { throw 'parent process not found' };",
    "$exe = $parent.ExecutablePath;",
    "if (-not $exe) { $exe = (Get-Process -Id $parent.ProcessId).Path };",
    "if (-not $exe) { throw 'cannot resolve executable path' };",
    "Start-Process -FilePath $exe -Verb RunAs",
  ].join(" ");
  const res = await runPowerShell(["-NoProfile", "-NonInteractive", "-Command", script], 120000);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "提权请求失败").trim());
  }
  return "relaunched";
}

// ---------------------------------------------------------------------------
// Windows bridge: the GUI and the CLI share scripts/netroute.ps1.
// ---------------------------------------------------------------------------

let scriptReady: Promise<string> | null = null;

export async function runPowerShell(args: string[], timeoutMs: number) {
  try {
    const res = await process.run("powershell.exe", args, { timeoutMs });
    if (res.code !== 0 && !String(res.stdout || "").trim() && !String(res.stderr || "").trim()) {
      return await process.run("pwsh.exe", args, { timeoutMs });
    }
    return res;
  } catch (err) {
    try {
      return await process.run("pwsh.exe", args, { timeoutMs });
    } catch {
      throw err;
    }
  }
}

async function ensureCoreScript(): Promise<string> {
  if (!scriptReady) {
    scriptReady = (async () => {
      const dir = process.dataDir ?? ".";
      await fs.mkdir(dir, { recursive: true });
      const file = `${dir}/netroute.ps1`;
      // Windows PowerShell 5.1 parses .ps1 as ANSI unless the file has a UTF-8 BOM;
      // our core contains Chinese messages, so always write the BOM.
      await fs.writeFile(file, "\uFEFF" + CORE_SCRIPT);
      return file;
    })();
  }
  return scriptReady;
}

function parseJsonOutput(stdout: string, stderr: string, code: number | null | undefined): any {
  const clean = stdout.replace(/^\uFEFF/, "").trim();
  if (!clean) {
    throw new Error(stderr.trim() || `PowerShell exited with code ${code ?? "unknown"}`);
  }
  let parsed: any;
  try {
    parsed = JSON.parse(clean);
  } catch {
    throw new Error(clean.slice(0, 300));
  }
  if (parsed && parsed.ok === false) {
    const message = String(parsed.error || "操作失败");
    if (message.startsWith("ADMIN_REQUIRED:")) throw adminRequiredError();
    throw new Error(message);
  }
  return parsed;
}

async function runCore(args: string[]): Promise<any> {
  const script = await ensureCoreScript();
  const result = await runPowerShell(
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args, "-Json"],
    60000,
  );
  return parseJsonOutput(result.stdout, result.stderr, result.code);
}

// ---------------------------------------------------------------------------
// Demo backend for Linux / web preview and headless tests.
// ---------------------------------------------------------------------------

const demoAdapters: Adapter[] = [
  {
    id: 12,
    guid: "{7E5A1B10-1111-4A2B-9C3D-000000000012}",
    name: "Wi-Fi",
    description: "Intel(R) Wi-Fi 6E AX211 160MHz",
    mac: "3C:6A:9D:41:8B:22",
    status: "Up",
    linkSpeed: "2.4 Gbps",
    kind: "wifi",
    virtual: false,
    ipv4: ["192.168.8.115"],
    ipv6: ["2404:7400:1a2b::115"],
    gateway4: "192.168.8.1",
    gateway6: "fe80::1",
    dns: ["192.168.8.1", "1.1.1.1"],
    suffix: "home.arpa",
    metric: 25,
    metric6: 25,
  },
  {
    id: 7,
    guid: "{7E5A1B10-2222-4A2B-9C3D-000000000007}",
    name: "Ethernet 2",
    description: "Realtek USB GbE Family Controller",
    mac: "00:E0:4C:68:12:9F",
    status: "Up",
    linkSpeed: "1 Gbps",
    kind: "ethernet",
    virtual: false,
    ipv4: ["10.0.0.5"],
    ipv6: [],
    gateway4: "10.0.0.1",
    gateway6: null,
    dns: ["10.0.0.1"],
    suffix: "corp.local",
    metric: 10,
    metric6: 10,
  },
  {
    id: 23,
    guid: "{7E5A1B10-3333-4A2B-9C3D-000000000023}",
    name: "Tailscale",
    description: "Tailscale Tunnel",
    mac: "00:00:00:00:00:00",
    status: "Up",
    linkSpeed: "100 Mbps",
    kind: "vpn",
    virtual: true,
    ipv4: ["100.122.160.125"],
    ipv6: ["fd7a:115c:a1e0::125"],
    gateway4: null,
    gateway6: null,
    dns: ["100.100.100.100"],
    suffix: "tailnet.ts.net",
    metric: 5,
    metric6: 5,
  },
  {
    id: 31,
    guid: "{7E5A1B10-4444-4A2B-9C3D-000000000031}",
    name: "WireGuard",
    description: "WireGuard Tunnel (wintun)",
    mac: "00:00:00:00:00:00",
    status: "Disconnected",
    linkSpeed: "0 bps",
    kind: "vpn",
    virtual: true,
    ipv4: ["10.66.0.2"],
    ipv6: [],
    gateway4: null,
    gateway6: null,
    dns: ["10.66.0.1"],
    suffix: "",
    metric: 5,
    metric6: 5,
  },
];

const demoRoutes: RouteEntry[] = [
  {
    id: "0.0.0.0/0|12|192.168.8.1",
    family: "IPv4",
    destination: "0.0.0.0/0",
    nextHop: "192.168.8.1",
    interfaceIndex: 12,
    interfaceAlias: "Wi-Fi",
    interfaceGuid: "{7E5A1B10-1111-4A2B-9C3D-000000000012}",
    metric: 25,
    protocol: "Dhcp",
    persistent: false,
    managed: false,
    locked: false,
  },
  {
    id: "10.0.0.0/24|7|10.0.0.1",
    family: "IPv4",
    destination: "10.0.0.0/24",
    nextHop: "10.0.0.1",
    interfaceIndex: 7,
    interfaceAlias: "Ethernet 2",
    interfaceGuid: "{7E5A1B10-2222-4A2B-9C3D-000000000007}",
    metric: 10,
    protocol: "NetMgmt",
    persistent: true,
    managed: false,
    locked: false,
  },
  {
    id: "192.168.8.0/24|12|0.0.0.0",
    family: "IPv4",
    destination: "192.168.8.0/24",
    nextHop: "0.0.0.0",
    interfaceIndex: 12,
    interfaceAlias: "Wi-Fi",
    interfaceGuid: "{7E5A1B10-1111-4A2B-9C3D-000000000012}",
    metric: 25,
    protocol: "Dhcp",
    persistent: false,
    managed: false,
    locked: false,
  },
  {
    id: "100.64.0.0/10|23|0.0.0.0",
    family: "IPv4",
    destination: "100.64.0.0/10",
    nextHop: "0.0.0.0",
    interfaceIndex: 23,
    interfaceAlias: "Tailscale",
    interfaceGuid: "{7E5A1B10-3333-4A2B-9C3D-000000000023}",
    metric: 5,
    protocol: "NetMgmt",
    persistent: false,
    managed: false,
    locked: false,
  },
  {
    id: "::/0|12|fe80::1",
    family: "IPv6",
    destination: "::/0",
    nextHop: "fe80::1",
    interfaceIndex: 12,
    interfaceAlias: "Wi-Fi",
    interfaceGuid: "{7E5A1B10-1111-4A2B-9C3D-000000000012}",
    metric: 25,
    protocol: "RA",
    persistent: false,
    managed: false,
    locked: false,
  },
];

function demoRule(partial: Partial<BindRule> & Pick<BindRule, "id" | "name" | "matchType" | "match" | "interfaceIndex">): BindRule {
  const adapter = demoAdapters.find((a) => a.id === partial.interfaceIndex);
  return {
    interfaceAlias: adapter?.name ?? `if${partial.interfaceIndex}`,
    interfaceGuid: adapter?.guid ?? "",
    nextHop: "",
    metric: 10,
    enabled: true,
    applied: [],
    resolvedIps: [],
    lastTtl: 0,
    lastResolvedAt: "",
    hits: 0,
    createdAt: "2026-12-29T10:00:00.000Z",
    ...partial,
  };
}

const demoRules: BindRule[] = [
  demoRule({ id: "r1a2b3c4", name: "公司内网走有线", matchType: "cidr", match: "10.20.0.0/16", interfaceIndex: 7, nextHop: "10.0.0.1", metric: 10 }),
  demoRule({ id: "r5d6e7f8", name: "OpenAI 走 Tailscale", matchType: "domain", match: "api.openai.com", interfaceIndex: 23, metric: 10 }),
  demoRule({ id: "r9a0b1c2", name: "测试网段走 Wi-Fi", matchType: "cidr", match: "172.16.88.0/24", interfaceIndex: 12, nextHop: "192.168.8.1", metric: 20, enabled: false }),
];

const demoDns: Record<string, { ip: string; ttl: number }[]> = {
  "api.openai.com": [
    { ip: "104.18.6.192", ttl: 300 },
    { ip: "2606:4700::6812:6c0", ttl: 300 },
  ],
  "github.com": [{ ip: "140.82.121.4", ttl: 60 }],
  "chatgpt.com": [{ ip: "104.18.32.47", ttl: 120 }],
};

let demoSnapshot: { createdAt: string; routes: RouteEntry[]; rules: BindRule[] } | null = null;
let demoLockStatus: LockStatus | null = null;
const demoAudit: AuditEntry[] = [];
// Demo-only: adding 192.0.2.0/24 (TEST-NET-1) simulates an operation that needs elevation.
let demoAdmin = false;

function demoLog(action: string, detail: string) {
  demoAudit.push({ at: new Date().toISOString(), action, detail, admin: true });
  if (demoAudit.length > 100) demoAudit.splice(0, demoAudit.length - 100);
}

function adapterGuid(interfaceIndex: number): string {
  return demoAdapters.find((a) => a.id === interfaceIndex)?.guid ?? "";
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function adapterAlias(interfaceIndex: number): string {
  return demoAdapters.find((a) => a.id === interfaceIndex)?.name ?? `if${interfaceIndex}`;
}

function adapterGateway(interfaceIndex: number, family: string): string {
  const adapter = demoAdapters.find((a) => a.id === interfaceIndex);
  if (family === "IPv6") return adapter?.gateway6 ?? "::";
  return adapter?.gateway4 ?? "0.0.0.0";
}

function routeId(destination: string, interfaceIndex: number, nextHop: string): string {
  return `${destination}|${interfaceIndex}|${nextHop}`;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = (value * 256 + Number(part)) >>> 0;
  }
  return value;
}

function resolveDemo(target: string): ResolvedRoute | null {
  const targetInt = ipv4ToInt(target);
  if (targetInt === null) return null;
  let best: RouteEntry | null = null;
  let bestPrefix = -1;
  for (const route of demoRoutes) {
    if (route.family !== "IPv4") continue;
    const [addr, prefixStr] = route.destination.split("/");
    const addrInt = ipv4ToInt(addr);
    const prefix = Number(prefixStr);
    if (addrInt === null) continue;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    if ((targetInt & mask) >>> 0 !== (addrInt & mask) >>> 0) continue;
    if (prefix > bestPrefix || (prefix === bestPrefix && best && route.metric < best.metric)) {
      best = route;
      bestPrefix = prefix;
    }
  }
  if (!best) return null;
  return {
    target,
    interfaceIndex: best.interfaceIndex,
    interfaceAlias: best.interfaceAlias,
    nextHop: best.nextHop,
    destinationPrefix: best.destination,
    routeMetric: best.metric,
    protocol: best.protocol,
  };
}

function demoAddRoute(input: RouteInput, log = true): RouteEntry {
  const checked = parseDestination(input.destination);
  if (!checked.ok) throw new Error(checked.error ?? "目标网段格式不正确");
  if (checked.family !== input.family) throw new Error(`${input.family} 路由的网段格式不匹配`);
  if (!demoAdapters.some((a) => a.id === input.interfaceIndex)) throw new Error("请选择有效的出站网卡");
  const dest = checked.cidr;
  const nextHop = input.nextHop.trim() || (input.family === "IPv6" ? "::" : "0.0.0.0");
  const id = routeId(dest, input.interfaceIndex, nextHop);
  const existingIndex = demoRoutes.findIndex((r) => r.id === id);
  const entry: RouteEntry = {
    id,
    family: input.family,
    destination: dest,
    nextHop,
    interfaceIndex: input.interfaceIndex,
    interfaceAlias: adapterAlias(input.interfaceIndex),
    interfaceGuid: adapterGuid(input.interfaceIndex),
    metric: Math.max(0, Math.round(input.metric)),
    protocol: "NetMgmt",
    persistent: input.persistent,
    managed: true,
    locked: existingIndex >= 0 ? demoRoutes[existingIndex].locked : false,
  };
  if (existingIndex >= 0) demoRoutes[existingIndex] = entry;
  else demoRoutes.push(entry);
  if (log) demoLog("routes.add", `dest=${dest} if=${input.interfaceIndex} nextHop=${nextHop} metric=${entry.metric} persistent=${input.persistent}`);
  return clone(entry);
}

function demoDeleteRoute(route: RouteEntry, force: boolean, log = true): number {
  if (route.locked) throw new Error("该路由已锁定，请先解锁再删除。");
  if ((route.destination === "0.0.0.0/0" || route.destination === "::/0") && !force) {
    throw new Error("删除默认路由可能导致断网，需要二次确认。");
  }
  const before = demoRoutes.length;
  for (let i = demoRoutes.length - 1; i >= 0; i--) {
    if (demoRoutes[i].id === route.id) demoRoutes.splice(i, 1);
  }
  if (demoRoutes.length === before) throw new Error("未找到要删除的路由");
  if (log) demoLog("routes.delete", `dest=${route.destination} if=${route.interfaceIndex} nextHop=${route.nextHop}`);
  return before - demoRoutes.length;
}

function demoApplyRules(): ApplyResult {
  const beforeRules = clone(demoRules);
  const beforeRoutes = clone(demoRoutes);
  const applied: ApplyResult["applied"] = [];
  const errors: ApplyResult["errors"] = [];
  const diff: ApplyDiff[] = [];
  const addedIds: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < demoRules.length; index++) {
    const rule = demoRules[index];
    if (!rule.enabled) continue;
    const adapter = demoAdapters.find((a) => a.guid === rule.interfaceGuid) ?? demoAdapters.find((a) => a.id === rule.interfaceIndex);
    if (!adapter) {
      errors.push({ ruleId: rule.id, name: rule.name, destination: rule.match, error: "绑定网卡不存在" });
      continue;
    }
    rule.interfaceIndex = adapter.id;
    rule.interfaceAlias = adapter.name;
    rule.interfaceGuid = adapter.guid;
    const targets: string[] = [];
    const resolvedIps: string[] = [];
    let minTtl = 0;
    if (rule.matchType === "cidr") {
      const parsed = parseDestination(rule.match);
      if (!parsed.ok) {
        errors.push({ ruleId: rule.id, name: rule.name, destination: rule.match, error: parsed.error ?? "网段格式不正确" });
        continue;
      }
      targets.push(parsed.cidr);
    } else {
      const records = demoDns[rule.match] ?? [];
      for (const rec of records) {
        resolvedIps.push(rec.ip);
        if (minTtl === 0 || (rec.ttl > 0 && rec.ttl < minTtl)) minTtl = rec.ttl;
        targets.push(rec.ip.includes(":") ? `${rec.ip}/128` : `${rec.ip}/32`);
      }
      if (targets.length === 0) {
        errors.push({ ruleId: rule.id, name: rule.name, destination: rule.match, error: "DNS 解析失败，未得到 A/AAAA 记录" });
        continue;
      }
    }
    rule.resolvedIps = resolvedIps;
    rule.lastTtl = minTtl;
    rule.lastResolvedAt = new Date().toISOString();
    const keys: string[] = [];
    let hit = false;
    for (const dest of targets) {
      const family = dest.includes(":") ? "IPv6" : "IPv4";
      const nh = rule.nextHop || adapterGateway(adapter.id, family);
      const destKey = `${dest}|${adapter.id}`;
      if (seen.has(destKey)) {
        diff.push({ action: "skip", destination: dest, interfaceIndex: adapter.id, nextHop: nh, ruleId: rule.id, ruleName: rule.name, reason: "被更高优先级规则覆盖" });
        continue;
      }
      const effectiveMetric = rule.metric + index;
      try {
        const entry = demoAddRoute({ family, destination: dest, nextHop: nh, interfaceIndex: adapter.id, metric: effectiveMetric, persistent: false }, false);
        keys.push(entry.id);
        addedIds.push(entry.id);
        seen.add(destKey);
        hit = true;
        applied.push({ ruleId: rule.id, name: rule.name, destination: dest, interfaceIndex: adapter.id, nextHop: entry.nextHop, metric: effectiveMetric, ok: true });
        diff.push({ action: "add", destination: dest, interfaceIndex: adapter.id, nextHop: entry.nextHop, metric: effectiveMetric, ruleId: rule.id, ruleName: rule.name, reason: `应用规则 #${index + 1}` });
      } catch (error) {
        errors.push({ ruleId: rule.id, name: rule.name, destination: dest, error: error instanceof Error ? error.message : String(error) });
      }
    }
    rule.applied = keys;
    if (hit) rule.hits += 1;
  }
  if (errors.length > 0) {
    demoRoutes.splice(0, demoRoutes.length, ...beforeRoutes);
    demoRules.splice(0, demoRules.length, ...beforeRules);
    for (const d of diff) if (d.action === "add") d.action = "rolled-back";
    demoLog("rules.apply", `success=false rolledBack=true errors=${errors.length}`);
    return { success: false, rolledBack: true, applied: [], errors, diff };
  }
  demoLog("rules.apply", `success=true applied=${applied.length}`);
  return { success: true, rolledBack: false, applied, errors: [], diff };
}

function demoClearRules(): number {
  const keys = new Set<string>();
  for (const rule of demoRules) {
    for (const key of rule.applied) keys.add(key);
    rule.applied = [];
  }
  let removed = 0;
  for (let i = demoRoutes.length - 1; i >= 0; i--) {
    if (keys.has(demoRoutes[i].id)) {
      demoRoutes.splice(i, 1);
      removed++;
    }
  }
  demoLog("rules.clear", `removedRoutes=${removed}`);
  return removed;
}

function demoRefreshRules(): DomainRefreshResult {
  const changed: DomainRefreshResult["changed"] = [];
  const errors: DomainRefreshResult["errors"] = [];
  for (const rule of demoRules) {
    if (!rule.enabled || rule.matchType !== "domain") continue;
    const records = demoDns[rule.match] ?? [];
    const ips = [...new Set(records.map((r) => r.ip))].sort();
    const oldIps = [...rule.resolvedIps].sort();
    if (ips.join(",") === oldIps.join(",")) continue;
    if (ips.length === 0) {
      errors.push({ ruleId: rule.id, name: rule.name, error: "DNS 解析失败" });
      continue;
    }
    for (const key of rule.applied) {
      const idx = demoRoutes.findIndex((r) => r.id === key);
      if (idx >= 0) demoRoutes.splice(idx, 1);
    }
    const adapter = demoAdapters.find((a) => a.guid === rule.interfaceGuid) ?? demoAdapters.find((a) => a.id === rule.interfaceIndex);
    const ifIndex = adapter?.id ?? rule.interfaceIndex;
    const keys: string[] = [];
    let minTtl = 0;
    for (const rec of records) {
      const dest = rec.ip.includes(":") ? `${rec.ip}/128` : `${rec.ip}/32`;
      const family = dest.includes(":") ? "IPv6" : "IPv4";
      const nh = rule.nextHop || adapterGateway(ifIndex, family);
      try {
        const entry = demoAddRoute({ family, destination: dest, nextHop: nh, interfaceIndex: ifIndex, metric: rule.metric, persistent: false }, false);
        keys.push(entry.id);
      } catch (error) {
        errors.push({ ruleId: rule.id, name: rule.name, error: error instanceof Error ? error.message : String(error) });
      }
      if (minTtl === 0 || (rec.ttl > 0 && rec.ttl < minTtl)) minTtl = rec.ttl;
    }
    rule.applied = keys;
    rule.resolvedIps = ips;
    rule.lastTtl = minTtl;
    rule.lastResolvedAt = new Date().toISOString();
    changed.push({ ruleId: rule.id, name: rule.name, domain: rule.match, oldIps, newIps: ips, ttl: minTtl });
  }
  demoLog("rules.refresh", `changed=${changed.length}`);
  return { changed, errors };
}

function demoDiagnose(target?: string): DoctorReport {
  const up = demoAdapters.filter((a) => a.status === "Up");
  const default4 = demoRoutes
    .filter((r) => r.destination === "0.0.0.0/0")
    .sort((a, b) => a.metric - b.metric)[0] ?? null;
  const default6 = demoRoutes
    .filter((r) => r.destination === "::/0")
    .sort((a, b) => a.metric - b.metric)[0] ?? null;
  const dnsReady = demoAdapters.filter((a) => a.dns.length > 0).length;
  const managed = demoRoutes.filter((r) => r.managed).length;
  const enabledRules = demoRules.filter((r) => r.enabled).length;
  const lockedCount = demoRoutes.filter((r) => r.locked).length;
  const checks = [
    { name: "网卡在线", ok: up.length > 0, detail: `${up.length} / ${demoAdapters.length} 张网卡在线` },
    {
      name: "IPv4 默认路由",
      ok: default4 !== null,
      detail: default4
        ? `${default4.destination} → ${default4.nextHop} (接口 ${default4.interfaceIndex}, metric ${default4.metric})`
        : "未找到 IPv4 默认路由",
    },
    {
      name: "IPv6 默认路由",
      ok: default6 !== null,
      detail: default6
        ? `${default6.destination} → ${default6.nextHop} (接口 ${default6.interfaceIndex})`
        : "未找到 IPv6 默认路由",
    },
    { name: "DNS 配置", ok: dnsReady > 0, detail: `${dnsReady} 张网卡已配置 DNS` },
    { name: "NetRoute 托管路由", ok: true, detail: `${managed} 条路由由 NetRoute 创建` },
    { name: "绑定规则", ok: true, detail: `${enabledRules} 条规则启用，共 ${demoRules.length} 条` },
    {
      name: "路由锁定",
      ok: demoLockStatus ? demoLockStatus.ok : true,
      detail: demoLockStatus
        ? `${lockedCount} 条路由已锁定；最近检查：${demoLockStatus.message}`
        : `${lockedCount} 条路由已锁定`,
    },
  ];
  let resolved: ResolvedRoute | null = null;
  if (target && target.trim()) {
    const found = resolveDemo(target.trim());
    resolved = found ?? {
      target: target.trim(),
      interfaceIndex: 0,
      interfaceAlias: "—",
      nextHop: "—",
      destinationPrefix: "—",
      routeMetric: 0,
      protocol: "—",
      error: "没有匹配的路由",
    };
  }
  return {
    generatedAt: new Date().toISOString(),
    admin: true,
    adapterCount: demoAdapters.length,
    upCount: up.length,
    routeCount: demoRoutes.length,
    ruleCount: demoRules.length,
    default4,
    default6,
    lockedCount,
    lockStatus: demoLockStatus,
    checks,
    resolved,
  };
}

// ---------------------------------------------------------------------------
// Public API (same shape for Windows and demo backends).
// ---------------------------------------------------------------------------

export async function listAdapters(): Promise<Adapter[]> {
  if (isWindows) {
    const res = await runCore(["-Command", "adapters"]);
    return res.adapters as Adapter[];
  }
  return clone(demoAdapters);
}

export async function listRoutes(): Promise<RouteEntry[]> {
  if (isWindows) {
    const res = await runCore(["-Command", "routes", "-Action", "list"]);
    return res.routes as RouteEntry[];
  }
  return clone(demoRoutes);
}

export async function listRules(): Promise<BindRule[]> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "list"]);
    return res.rules as BindRule[];
  }
  return clone(demoRules);
}

export async function addRoute(input: RouteInput): Promise<RouteEntry> {
  if (isWindows) {
    const res = await runCore([
      "-Command", "routes", "-Action", "add",
      "-Destination", input.destination.trim(),
      "-InterfaceIndex", String(input.interfaceIndex),
      "-NextHop", input.nextHop.trim(),
      "-Metric", String(input.metric),
      "-Persistent", input.persistent ? "1" : "0",
    ]);
    return res.route as RouteEntry;
  }
  const parsed = parseDestination(input.destination);
  if (!demoAdmin && parsed.ok && parsed.cidr === "192.0.2.0/24") throw adminRequiredError();
  return demoAddRoute(input);
}

export async function updateRoute(oldRoute: RouteEntry, input: RouteInput): Promise<RouteEntry> {
  if (isWindows) {
    const res = await runCore([
      "-Command", "routes", "-Action", "update",
      "-OldDestination", oldRoute.destination,
      "-OldInterfaceIndex", String(oldRoute.interfaceIndex),
      "-OldNextHop", oldRoute.nextHop,
      "-Destination", input.destination.trim(),
      "-InterfaceIndex", String(input.interfaceIndex),
      "-NextHop", input.nextHop.trim(),
      "-Metric", String(input.metric),
      "-Persistent", input.persistent ? "1" : "0",
    ]);
    return res.route as RouteEntry;
  }
  demoDeleteRoute(oldRoute, true);
  return demoAddRoute(input);
}

export async function deleteRoute(route: RouteEntry, force = false): Promise<number> {
  if (isWindows) {
    const res = await runCore([
      "-Command", "routes", "-Action", "delete",
      "-Destination", route.destination,
      "-InterfaceIndex", String(route.interfaceIndex),
      "-NextHop", route.nextHop,
      "-Persistent", route.persistent ? "1" : "0",
      ...(force ? ["-Force"] : []),
    ]);
    return Number(res.removed ?? 1);
  }
  return demoDeleteRoute(route, force);
}

export async function addRule(input: RuleInput): Promise<BindRule> {
  if (isWindows) {
    const res = await runCore([
      "-Command", "rules", "-Action", "add",
      "-Name", input.name.trim() || input.match.trim(),
      "-MatchType", input.matchType,
      "-Match", input.match.trim(),
      "-InterfaceIndex", String(input.interfaceIndex),
      "-NextHop", input.nextHop.trim(),
      "-Metric", String(input.metric),
    ]);
    return res.rule as BindRule;
  }
  const rule: BindRule = demoRule({
    id: Math.random().toString(16).slice(2, 10).padEnd(8, "0").slice(0, 8),
    name: input.name.trim() || input.match.trim(),
    matchType: input.matchType,
    match: input.match.trim(),
    interfaceIndex: input.interfaceIndex,
    nextHop: input.nextHop.trim(),
    metric: input.metric,
    createdAt: new Date().toISOString(),
  });
  demoRules.push(rule);
  demoLog("rules.add", `id=${rule.id} matchType=${rule.matchType} match=${rule.match} if=${rule.interfaceIndex}`);
  return clone(rule);
}

export async function deleteRule(id: string): Promise<number> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "delete", "-Id", id]);
    return Number(res.removedRoutes ?? 0);
  }
  const idx = demoRules.findIndex((r) => r.id === id);
  if (idx < 0) throw new Error("未找到该规则");
  let removed = 0;
  for (const key of demoRules[idx].applied) {
    const route = demoRoutes.find((r) => r.id === key);
    if (route) removed += demoDeleteRoute(route, true, false);
  }
  demoRules.splice(idx, 1);
  demoLog("rules.delete", `id=${id} removedRoutes=${removed}`);
  return removed;
}

export async function toggleRule(id: string): Promise<BindRule> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "toggle", "-Id", id]);
    return res.rule as BindRule;
  }
  const rule = demoRules.find((r) => r.id === id);
  if (!rule) throw new Error("未找到该规则");
  rule.enabled = !rule.enabled;
  demoLog("rules.toggle", `id=${id} enabled=${rule.enabled}`);
  return clone(rule);
}

export async function reorderRule(id: string, direction: "up" | "down"): Promise<BindRule[]> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "reorder", "-Id", id, "-Direction", direction]);
    return (res.rules ?? []) as BindRule[];
  }
  const idx = demoRules.findIndex((r) => r.id === id);
  if (idx < 0) throw new Error("未找到该规则");
  const swap = direction === "up" ? idx - 1 : idx + 1;
  if (swap >= 0 && swap < demoRules.length) {
    const tmp = demoRules[idx];
    demoRules[idx] = demoRules[swap];
    demoRules[swap] = tmp;
    demoLog("rules.reorder", `id=${id} direction=${direction}`);
  }
  return clone(demoRules);
}

export async function applyRules(): Promise<ApplyResult> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "apply"]);
    return {
      success: res.success !== false,
      rolledBack: res.rolledBack === true,
      applied: res.applied ?? [],
      errors: res.errors ?? [],
      diff: res.diff ?? [],
    };
  }
  return demoApplyRules();
}

export async function refreshDomainRules(): Promise<DomainRefreshResult> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "refresh"]);
    return { changed: res.changed ?? [], errors: res.errors ?? [] };
  }
  return demoRefreshRules();
}

export async function clearAppliedRules(): Promise<number> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "clear"]);
    return Number(res.removedRoutes ?? 0);
  }
  return demoClearRules();
}

export async function diagnose(target?: string): Promise<DoctorReport> {
  if (isWindows) {
    const args = ["-Command", "diagnose"];
    if (target && target.trim()) args.push("-Target", target.trim());
    const res = await runCore(args);
    return res.report as DoctorReport;
  }
  return demoDiagnose(target);
}

export async function saveSnapshot(): Promise<{ path: string; routes: number; rules: number }> {
  if (isWindows) {
    const res = await runCore(["-Command", "routes", "-Action", "snapshot"]);
    return { path: String(res.path), routes: Number(res.routes ?? 0), rules: Number(res.rules ?? 0) };
  }
  demoSnapshot = {
    createdAt: new Date().toISOString(),
    routes: clone(demoRoutes),
    rules: clone(demoRules),
  };
  return { path: "内存快照（演示模式）", routes: demoRoutes.length, rules: demoRules.length };
}

export async function restoreSnapshot(): Promise<{ path: string; addedRoutes: number; rules: number }> {
  if (isWindows) {
    const res = await runCore(["-Command", "routes", "-Action", "restore"]);
    return { path: String(res.path), addedRoutes: Number(res.addedRoutes ?? 0), rules: Number(res.rules ?? 0) };
  }
  if (!demoSnapshot) throw new Error("还没有可恢复的快照，请先保存一次快照。");
  const existing = new Set(demoRoutes.map((r) => r.id));
  let added = 0;
  for (const route of demoSnapshot.routes) {
    if (!existing.has(route.id)) {
      demoRoutes.push(clone(route));
      added++;
    }
  }
  demoRules.splice(0, demoRules.length, ...clone(demoSnapshot.rules));
  return { path: `内存快照 ${demoSnapshot.createdAt}`, addedRoutes: added, rules: demoRules.length };
}

// ---------------------------------------------------------------------------
// Interface metric, route lock & watcher.
// ---------------------------------------------------------------------------

export async function setAdapterMetric(
  interfaceIndex: number,
  metric: number | null,
  family: "IPv4" | "IPv6" | "Both",
): Promise<void> {
  if (isWindows) {
    const args = [
      "-Command", "adapters", "-Action", "set-metric",
      "-InterfaceIndex", String(interfaceIndex),
      "-Family", family,
    ];
    if (metric === null) args.push("-Automatic", "1");
    else args.push("-Metric", String(metric));
    await runCore(args);
    return;
  }
  const adapter = demoAdapters.find((a) => a.id === interfaceIndex);
  if (!adapter) throw new Error("网卡不存在");
  if (metric === null) return;
  if (family === "IPv4" || family === "Both") adapter.metric = metric;
  if (family === "IPv6" || family === "Both") adapter.metric6 = metric;
  demoLog("adapters.set-metric", `interface=${interfaceIndex} family=${family} metric=${metric}`);
}

function demoLockedRoutes(): LockedRoute[] {
  return demoRoutes
    .filter((route) => route.locked)
    .map((route) => ({
      key: route.id,
      destination: route.destination,
      nextHop: route.nextHop,
      interfaceIndex: route.interfaceIndex,
      metric: route.metric,
      persistent: route.persistent,
      family: route.family,
      lockedAt: new Date().toISOString(),
      lastResult: "ok",
      lastError: "",
      lastCheckedAt: new Date().toISOString(),
    }));
}

export async function listLocked(): Promise<{ locked: LockedRoute[]; status: LockStatus | null }> {
  if (isWindows) {
    const res = await runCore(["-Command", "lock", "-Action", "list"]);
    return { locked: (res.locked ?? []) as LockedRoute[], status: (res.status ?? null) as LockStatus | null };
  }
  return { locked: demoLockedRoutes(), status: demoLockStatus };
}

export async function lockRoute(route: RouteEntry): Promise<LockedRoute> {
  if (isWindows) {
    const res = await runCore([
      "-Command", "lock", "-Action", "add",
      "-Destination", route.destination,
      "-InterfaceIndex", String(route.interfaceIndex),
      "-NextHop", route.nextHop,
      "-Metric", String(route.metric),
      "-Persistent", route.persistent ? "1" : "0",
    ]);
    return res.entry as LockedRoute;
  }
  const target = demoRoutes.find((r) => r.id === route.id);
  if (!target) throw new Error("未找到要锁定的路由");
  target.locked = true;
  demoLog("lock.add", `dest=${target.destination} if=${target.interfaceIndex} nextHop=${target.nextHop}`);
  const locked = demoLockedRoutes();
  demoLockStatus = {
    at: new Date().toISOString(),
    ok: true,
    lockedCount: locked.length,
    relocked: 0,
    errors: 0,
    message: `已锁定 ${target.destination}`,
  };
  return clone(locked.find((l) => l.key === target.id)!);
}

export async function unlockRoute(route: RouteEntry): Promise<number> {
  if (isWindows) {
    const res = await runCore([
      "-Command", "lock", "-Action", "remove",
      "-Destination", route.destination,
      "-InterfaceIndex", String(route.interfaceIndex),
      "-NextHop", route.nextHop,
    ]);
    return Number(res.removed ?? 0);
  }
  const target = demoRoutes.find((r) => r.id === route.id);
  if (!target) throw new Error("未找到要解锁的路由");
  target.locked = false;
  demoLog("lock.remove", `dest=${target.destination} if=${target.interfaceIndex}`);
  const remaining = demoRoutes.filter((r) => r.locked).length;
  demoLockStatus = remaining === 0
    ? null
    : {
        at: new Date().toISOString(),
        ok: true,
        lockedCount: remaining,
        relocked: 0,
        errors: 0,
        message: `已解锁 ${target.destination}`,
      };
  return 1;
}

export async function reconcileLocks(): Promise<LockReconcileResult> {
  if (isWindows) {
    const res = await runCore(["-Command", "lock", "-Action", "reconcile"]);
    return res.result as LockReconcileResult;
  }
  const locked = demoRoutes.filter((r) => r.locked);
  const relocked: LockReconcileResult["relocked"] = [];
  const errors: LockReconcileResult["errors"] = [];
  for (const route of locked) {
    const current = demoRoutes.find((r) => r.id === route.id);
    if (!current) {
      try {
        const added = demoAddRoute({
          family: route.family,
          destination: route.destination,
          nextHop: route.nextHop,
          interfaceIndex: route.interfaceIndex,
          metric: route.metric,
          persistent: route.persistent,
        });
        added.locked = true;
        relocked.push({
          key: added.id,
          destination: added.destination,
          interfaceIndex: added.interfaceIndex,
          nextHop: added.nextHop,
          metric: added.metric,
          reason: "missing",
        });
      } catch (error) {
        errors.push({
          key: route.id,
          destination: route.destination,
          interfaceIndex: route.interfaceIndex,
          nextHop: route.nextHop,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  const ok = errors.length === 0;
  const at = new Date().toISOString();
  const message = !ok
    ? `锁定失败：${errors.length} 条路由未能恢复`
    : relocked.length > 0
      ? `已重新锁定 ${relocked.length} 条路由`
      : "全部锁定路由正常";
  demoLockStatus = { at, ok, lockedCount: locked.length, relocked: relocked.length, errors: errors.length, message };
  demoLog("lock.reconcile", `ok=${ok} relocked=${relocked.length} errors=${errors.length}`);
  return { ok, relocked, errors, lockedCount: locked.length, at, message };
}

export interface LockWatcherHandle {
  stop: () => void;
}

/** Spawns the long-running PowerShell lock watcher; null outside Windows. */
export function watchLocks(
  onEvent: (event: LockWatchEvent) => void,
  onExit: (result: { code?: number | null; signal?: string | null; error?: string | null }) => void,
): LockWatcherHandle | null {
  if (!isWindows) return null;
  let stopped = false;
  let child: ReturnType<typeof process.spawn> | null = null;
  void ensureCoreScript().then((script) => {
    if (stopped) return;
    try {
      child = process.spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Command", "lock", "-Action", "watch", "-Interval", "4", "-Json"],
        { lines: true },
      );
      child.on("stdout", (line: string) => {
        const text = line.replace(/^\uFEFF/, "").trim();
        if (!text) return;
        try {
          onEvent(JSON.parse(text) as LockWatchEvent);
        } catch {
          // ignore non-JSON log lines
        }
      });
      child.on("stderr", (_line: string) => {});
      child.on("exit", (result) => {
        if (!stopped) onExit(result as { code?: number | null; signal?: string | null; error?: string | null });
      });
    } catch (error) {
      if (!stopped) onExit({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  return {
    stop() {
      stopped = true;
      try {
        child?.kill();
      } catch {
        // already gone
      }
    },
  };
}

export async function setAdapterDns(interfaceIndex: number, dns: string[], suffix: string): Promise<void> {
  if (isWindows) {
    await runCore([
      "-Command", "adapters", "-Action", "set-dns",
      "-InterfaceIndex", String(interfaceIndex),
      "-Dns", dns.join(","),
      "-Suffix", suffix,
    ]);
    return;
  }
  const adapter = demoAdapters.find((a) => a.id === interfaceIndex);
  if (!adapter) throw new Error("网卡不存在");
  for (const server of dns) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(server) && !server.includes(":")) {
      throw new Error(`DNS 地址不合法：${server}`);
    }
  }
  adapter.dns = [...dns];
  adapter.suffix = suffix;
  demoLog("adapters.set-dns", `interface=${interfaceIndex} dns=${dns.join(",")} suffix=${suffix}`);
}

export async function exportRoutes(format: "script" | "csv" | "json"): Promise<{ path: string; format: string }> {
  if (isWindows) {
    const res = await runCore(["-Command", "routes", "-Action", "export", "-Format", format]);
    return { path: String(res.path), format: String(res.format ?? format) };
  }
  const name = format === "script" ? "netroute-routes.cmd" : format === "csv" ? "netroute-routes.csv" : "netroute-export.json";
  demoLog("routes.export", `format=${format} path=${name}`);
  return { path: `%LOCALAPPDATA%\\NetRoute\\${name}（演示模式）`, format };
}

export async function listAudit(limit = 20): Promise<AuditEntry[]> {
  if (isWindows) {
    const res = await runCore(["-Command", "audit", "-Limit", String(limit)]);
    return (res.audit ?? []) as AuditEntry[];
  }
  return clone(demoAudit.slice(-limit).reverse());
}

export async function nettest(kind: NettestResult["kind"], target: string, port?: number): Promise<NettestResult> {
  if (isWindows) {
    const args = ["-Command", "nettest", "-Action", kind, "-Target", target.trim()];
    if (kind === "port" && port) args.push("-Port", String(port));
    const res = await runCore(args);
    return res.result as NettestResult;
  }
  const t = target.trim();
  if (kind === "ping") {
    return { kind, target: t, success: true, summary: `4 个包收到 4 个，延迟 min 14ms / avg 21.5ms / max 32ms（演示）`, lines: [], records: [] };
  }
  if (kind === "port") {
    const p = port ?? 443;
    const open = [80, 443, 22, 53].includes(p);
    return { kind, target: t, port: p, success: open, summary: `${t}:${p} ${open ? "可连接（TCP 开放）" : "连接失败（关闭或被过滤）"}（演示）`, lines: [], records: [] };
  }
  if (kind === "dns") {
    const records = (demoDns[t] ?? []).map((r) => ({ type: r.ip.includes(":") ? "AAAA" : "A", value: r.ip, ttl: r.ttl }));
    return {
      kind,
      target: t,
      success: records.length > 0,
      summary: records.length > 0 ? `解析到 ${records.length} 条 A/AAAA 记录（演示）` : "未解析到 A/AAAA 记录（演示）",
      lines: [],
      records,
    };
  }
  return {
    kind: "traceroute",
    target: t,
    success: true,
    summary: "traceroute 完成，共 5 行（演示）",
    lines: [
      `tracing route to ${t} over a maximum of 15 hops`,
      "  1    1 ms    1 ms    1 ms  192.168.8.1",
      "  2    4 ms    3 ms    4 ms  192.168.100.1",
      "  3    9 ms    8 ms    9 ms  10.64.0.1",
      "  4   18 ms   17 ms   18 ms  " + t,
      "Trace complete.",
    ],
    records: [],
  };
}
