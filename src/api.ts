import fs from "fs/promises";
import process from "process";
import { CORE_SCRIPT } from "./core-script";
import type {
  Adapter,
  ApplyDiff,
  ApplyResult,
  AuditEntry,
  BindRule,
  CoreSnapshot,
  DoctorReport,
  DomainRefreshResult,
  LockReconcileResult,
  LockStatus,
  LockWatchEvent,
  LockedRoute,
  NettestResult,
  ResolvedRoute,
  RouteEntry,
  RouteHistoryEntry,
  RouteInput,
  RuleConflict,
  RuleInput,
  RuleTestMatch,
  RuleTestResult,
  RuleTestRoute,
} from "./types";
import { parseDestination } from "./netmask";
import { detectRuleConflicts } from "./conflicts";

// NETROUTE_FORCE_DEMO=1 runs the UI tests on Windows CI against the in-memory demo backend
// instead of touching the runner's real network configuration.
const forceDemo = process.env.NETROUTE_FORCE_DEMO === "1";
export const isWindows = process.platform === "windows" && !forceDemo;
export const runtimeLabel = () =>
  isWindows ? "Windows 原生 · PowerShell 核心" : forceDemo ? "演示模式 · CI 测试" : "演示模式 · 非 Windows 预览";

/** One mutating core operation: its key, its human label and its exact core CLI args. */
export interface CoreOp {
  key: string;
  label: string;
  args: string[];
}

export function isAdminRequiredError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "ADMIN_REQUIRED";
}

function adminRequiredError(): Error {
  const error = new Error("需要管理员权限") as Error & { code?: string };
  error.code = "ADMIN_REQUIRED";
  return error;
}

// ---------------------------------------------------------------------------
// Core CLI arguments. Each mutating action is described once, so a normal run and
// an elevated (UAC) run send the core exactly the same arguments.
// ---------------------------------------------------------------------------

const onOff = (value: boolean) => (value ? "1" : "0");

export function routeAddArgs(input: RouteInput): string[] {
  return [
    "-Command", "routes", "-Action", "add",
    "-Destination", input.destination.trim(),
    "-InterfaceIndex", String(input.interfaceIndex),
    "-NextHop", input.nextHop.trim(),
    "-Metric", String(input.metric),
    "-Persistent", onOff(input.persistent),
  ];
}

export function routeUpdateArgs(oldRoute: RouteEntry, input: RouteInput): string[] {
  return [
    "-Command", "routes", "-Action", "update",
    "-OldDestination", oldRoute.destination,
    "-OldInterfaceIndex", String(oldRoute.interfaceIndex),
    "-OldNextHop", oldRoute.nextHop,
    "-Destination", input.destination.trim(),
    "-InterfaceIndex", String(input.interfaceIndex),
    "-NextHop", input.nextHop.trim(),
    "-Metric", String(input.metric),
    "-Persistent", onOff(input.persistent),
  ];
}

export function routeDeleteArgs(route: RouteEntry, force = false): string[] {
  return [
    "-Command", "routes", "-Action", "delete",
    "-Destination", route.destination,
    "-InterfaceIndex", String(route.interfaceIndex),
    "-NextHop", route.nextHop,
    "-Persistent", onOff(route.persistent),
    ...(force ? ["-Force"] : []),
  ];
}

export function routeDisableArgs(route: RouteEntry, force = false): string[] {
  return [
    "-Command", "routes", "-Action", "disable",
    "-Destination", route.destination,
    "-InterfaceIndex", String(route.interfaceIndex),
    "-NextHop", route.nextHop,
    "-Persistent", onOff(route.persistent),
    ...(force ? ["-Force"] : []),
  ];
}

export function routeEnableArgs(entry: RouteHistoryEntry): string[] {
  return ["-Command", "routes", "-Action", "enable", "-Id", entry.id];
}

export function routeForgetArgs(entry: RouteHistoryEntry): string[] {
  return ["-Command", "routes", "-Action", "forget", "-Id", entry.id];
}

export function adapterMetricArgs(
  interfaceIndex: number,
  metric: number | null,
  family: "IPv4" | "IPv6" | "Both",
): string[] {
  const args = ["-Command", "adapters", "-Action", "set-metric", "-InterfaceIndex", String(interfaceIndex), "-Family", family];
  if (metric === null) args.push("-Automatic", "1");
  else args.push("-Metric", String(metric));
  return args;
}

export function adapterDnsArgs(interfaceIndex: number, dns: string[], suffix: string): string[] {
  return [
    "-Command", "adapters", "-Action", "set-dns",
    "-InterfaceIndex", String(interfaceIndex),
    "-Dns", dns.join(","),
    "-Suffix", suffix,
  ];
}

export function rulesApplyArgs(): string[] {
  return ["-Command", "rules", "-Action", "apply"];
}

export function rulesRefreshArgs(): string[] {
  return ["-Command", "rules", "-Action", "refresh"];
}

export function rulesClearArgs(): string[] {
  return ["-Command", "rules", "-Action", "clear"];
}

export function rulesUpdateArgs(id: string, input: RuleInput): string[] {
  return [
    "-Command", "rules", "-Action", "update",
    "-Id", id,
    "-Name", input.name.trim() || input.match.trim(),
    "-MatchType", input.matchType,
    "-Match", input.match.trim(),
    "-InterfaceIndex", String(input.interfaceIndex),
    "-NextHop", input.nextHop.trim(),
    "-Metric", String(input.metric),
  ];
}

export function rulesDeleteArgs(id: string): string[] {
  return ["-Command", "rules", "-Action", "delete", "-Id", id];
}

export function lockAddArgs(route: RouteEntry): string[] {
  return [
    "-Command", "lock", "-Action", "add",
    "-Destination", route.destination,
    "-InterfaceIndex", String(route.interfaceIndex),
    "-NextHop", route.nextHop,
    "-Metric", String(route.metric),
    "-Persistent", onOff(route.persistent),
  ];
}

export function lockRemoveArgs(route: RouteEntry): string[] {
  return [
    "-Command", "lock", "-Action", "remove",
    "-Destination", route.destination,
    "-InterfaceIndex", String(route.interfaceIndex),
    "-NextHop", route.nextHop,
  ];
}

export function lockReconcileArgs(): string[] {
  return ["-Command", "lock", "-Action", "reconcile"];
}

export function snapshotRestoreArgs(): string[] {
  return ["-Command", "routes", "-Action", "restore"];
}

// ---------------------------------------------------------------------------
// Single-operation elevation: one UAC prompt runs exactly one core command and
// writes its JSON result to a file the (non-elevated) app can read back.
// ---------------------------------------------------------------------------

function elevatedResultPath(): string | null {
  return process.dataDir ? `${process.dataDir}/elevated-result.json` : null;
}

function quoteArg(value: string): string {
  // The elevated powershell.exe parses its own command line: values must be double-quoted.
  // (Single quotes stay part of the path/argument: `-File 'C:\x.ps1'` is not a valid path.)
  return `"${value.replace(/"/g, '\\"')}"`;
}

/** Writes the launcher script that asks UAC for one elevated core run and waits for it. */
export function buildElevateHelperScript(argLine: string): string {
  // Single-quoted PowerShell literal: double quotes inside stay literal for the child process.
  const literal = argLine.replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'Stop'",
    `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '${literal}'`,
    "exit $p.ExitCode",
  ].join("\n");
}

/** Core switches that take no value (every other -Flag is followed by one value). */
const CORE_SWITCHES = new Set(["-json", "-force"]);

/** Builds the argument line handed to the elevated powershell.exe. */
export function buildElevatedArgLine(script: string, args: string[], stateDir: string, resultFile: string): string {
  const pieces = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", quoteArg(script)];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) {
      pieces.push(quoteArg(arg));
      continue;
    }
    // Parameter names stay bare: PowerShell binds a quoted '-Name' as a positional argument,
    // not as a parameter. Values are single-quoted (inner single quotes doubled).
    pieces.push(arg);
    if (CORE_SWITCHES.has(arg.toLowerCase())) continue;
    const value = args[i + 1];
    if (value === undefined) continue;
    pieces.push(quoteArg(value));
    i++;
  }
  pieces.push("-StateDir", quoteArg(stateDir), "-ResultFile", quoteArg(resultFile), "-Json");
  return pieces.join(" ");
}

/**
 * Runs one core operation elevated (UAC). The elevated child writes its JSON result to
 * `<dataDir>/elevated-result.json`, which is parsed exactly like a normal run.
 */
export async function runCoreElevated(args: string[]): Promise<any> {
  if (!isWindows) {
    // Demo mode has no UAC: grant admin for this op and replay it against the demo backend.
    demoAdmin = true;
    return demoRunCore(args);
  }
  const script = await ensureCoreScript();
  const stateDir = process.dataDir;
  const out = elevatedResultPath();
  if (!stateDir || !out) throw new Error("无法写入提权结果文件（dataDir 不可用）");
  try {
    await fs.unlink(out);
  } catch {
    // no stale result to clear
  }
  const argLine = buildElevatedArgLine(script, args, stateDir, out);
  const helper = `${stateDir}/elevate-helper.ps1`;
  await fs.writeFile(helper, buildElevateHelperScript(argLine));
  const res = await runPowerShell(
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper],
    180000,
  );
  let text = "";
  try {
    text = await fs.readFile(out, "utf8");
  } catch {
    // the elevated run never wrote a result
  }
  if (text.trim()) return parseCorePayload(text, "提权执行失败");
  const stderr = String(res.stderr || "").trim();
  if (/cancel+ed|取消/i.test(stderr)) throw new Error("已取消管理员授权");
  throw new Error(stderr || `提权执行失败（退出码 ${res.code ?? "未知"}）`);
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

/** Parses a core JSON payload (stdout or the elevated result file) the same way. */
export function parseCorePayload(raw: string, fallback: string): any {
  const clean = raw.replace(/^\uFEFF/, "").trim();
  if (!clean) throw new Error(fallback);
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

function parseJsonOutput(stdout: string, stderr: string, code: number | null | undefined): any {
  return parseCorePayload(stdout, stderr.trim() || `PowerShell exited with code ${code ?? "unknown"}`);
}

/** Every core call gets the app's own -StateDir, so elevated and normal runs share one state file. */
function withStateDir(args: string[]): string[] {
  return process.dataDir ? [...args, "-StateDir", process.dataDir] : args;
}

/** Core flags that take no value (bare names, as argsToParams strips the dash). */
const PARAM_SWITCHES = new Set(["json", "force"]);

/**
 * Turns a core CLI argument list (`["-Command", "routes", "-Action", "list", "-Json"]`) into
 * the named-parameter object the serve host splats onto the core script. A flag takes the
 * next token as its value unless it is a switch (`-Json`, `-Force`) or has no value at all;
 * a repeated flag keeps the last value. Positional tokens map to `Command` / `Action`.
 */
export function argsToParams(args: string[]): Record<string, string | boolean> {
  const params: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const name = arg.replace(/^-+/, "");
    if (!name) continue;
    const next = args[i + 1];
    if (PARAM_SWITCHES.has(name.toLowerCase()) || next === undefined || next.startsWith("-")) {
      params[name] = true;
      continue;
    }
    params[name] = next;
    i++;
  }
  for (const [index, key] of ["Command", "Action"].entries()) {
    const value = positional[index];
    if (value !== undefined && params[key] === undefined) params[key] = value;
  }
  return params;
}

// ---------------------------------------------------------------------------
// Persistent PowerShell host: one long-lived powershell.exe answers every core
// call over stdin/stdout JSON lines, so the CIM modules load only once and a
// call costs tens of ms instead of a fresh ~1 s process start.
// ---------------------------------------------------------------------------

const CORE_TIMEOUT_MS = 60000;
/** Unexpected host exits tolerated before we give up and stay on one-shot runs. */
const CORE_HOST_MAX_FAILURES = 3;

interface PendingCall {
  resolve: (text: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface CoreHost {
  child: ReturnType<typeof process.spawn>;
  pending: Map<number, PendingCall>;
  nextId: number;
}

let coreHost: CoreHost | null = null;
let coreHostPromise: Promise<CoreHost | null> | null = null;
let coreHostFailures = 0;

/** Drops a host: every waiting call rejects and the next call spawns a fresh one. */
function failCoreHost(host: CoreHost, error: Error): void {
  for (const call of host.pending.values()) {
    clearTimeout(call.timer);
    call.reject(error);
  }
  host.pending.clear();
  if (coreHost === host) {
    coreHost = null;
    coreHostPromise = null;
  }
  try {
    host.child.kill();
    host.child.dispose();
  } catch {
    // already gone
  }
}

/**
 * Encodes one serve request as a single line of ASCII-only JSON: the pipe carries UTF-8,
 * but PowerShell decodes stdin with the console code page, so non-ASCII (Chinese rule
 * names, for one) travels as `\uXXXX` escapes that ConvertFrom-Json turns back into text.
 */
export function encodeServeRequest(id: number, params: Record<string, string | boolean>): string {
  return JSON.stringify({ id, params }).replace(
    /[^\x00-\x7f]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** Parses one serve reply line; null for anything that is not a JSON response. */
export function parseServeLine(line: string): { id?: number; text?: string; error?: string } | null {
  const clean = line.replace(/^\uFEFF/, "").trim();
  if (!clean) return null;
  try {
    return JSON.parse(clean) as { id?: number; text?: string; error?: string };
  } catch {
    return null; // PowerShell banners and other non-JSON chatter
  }
}

async function startCoreHost(): Promise<CoreHost | null> {
  if (coreHostFailures >= CORE_HOST_MAX_FAILURES) return null;
  const script = await ensureCoreScript();
  try {
    const child = process.spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Command", "serve"],
      { lines: true, stdin: "pipe" },
    );
    const host: CoreHost = { child, pending: new Map(), nextId: 1 };
    child.on("stdout", (line: string) => {
      const reply = parseServeLine(line);
      if (!reply || reply.id === undefined) return;
      const call = host.pending.get(reply.id);
      if (!call) return;
      host.pending.delete(reply.id);
      clearTimeout(call.timer);
      // A `Fail` arrives as `error` holding the same {ok:false,error} JSON a one-shot run
      // prints, so both paths go through parseCorePayload (and its ADMIN_REQUIRED mapping).
      call.resolve(String(reply.text ?? reply.error ?? ""));
    });
    child.on("stderr", (_line: string) => {});
    child.on("exit", () => {
      coreHostFailures++;
      failCoreHost(host, new Error("PowerShell 宿主进程已退出"));
    });
    coreHost = host;
    return host;
  } catch {
    coreHostFailures = CORE_HOST_MAX_FAILURES;
    return null;
  }
}

/** Single-flight host acquisition: overlapping core calls share one host, never spawn two. */
function acquireCoreHost(): Promise<CoreHost | null> {
  if (!coreHostPromise) {
    coreHostPromise = startCoreHost();
    void coreHostPromise.catch(() => {});
  }
  return coreHostPromise;
}

/** Sends one request to the host; null means "fall back to a one-shot run". */
async function runCoreViaHost(params: Record<string, string | boolean>): Promise<string | null> {
  const host = await acquireCoreHost();
  if (!host) return null;
  const id = host.nextId++;
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("PowerShell 宿主响应超时")), CORE_TIMEOUT_MS);
      host.pending.set(id, { resolve, reject, timer });
      try {
        host.child.write(`${encodeServeRequest(id, params)}\n`);
      } catch (error) {
        host.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  } catch {
    // Transport trouble only: a core failure comes back as text and already resolved.
    if (coreHost === host) failCoreHost(host, new Error("PowerShell 宿主不可用"));
    return null;
  }
}

async function runCore(args: string[]): Promise<any> {
  const viaHost = await runCoreViaHost(argsToParams(withStateDir(args)));
  if (viaHost !== null) return parseCorePayload(viaHost, "PowerShell 宿主无响应");
  const script = await ensureCoreScript();
  const result = await runPowerShell(
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...withStateDir(args), "-Json"],
    CORE_TIMEOUT_MS,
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
// Routes added through NetRoute (demo mirror of the core's state.routeHistory).
const demoRouteHistory: RouteHistoryEntry[] = [];

function demoLog(action: string, detail: string, command = "", steps: string[] = []) {
  const entry: AuditEntry = { at: new Date().toISOString(), action, detail, admin: true };
  if (command) entry.command = command;
  if (steps.length > 0) entry.steps = steps;
  demoAudit.push(entry);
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

/** Expands an IPv6 address to 32 hex digits; null when it is not a valid IPv6 literal. */
function ipv6Hex(ip: string): string | null {
  const text = ip.trim().toLowerCase();
  if (!text.includes(":")) return null;
  const parts = text.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const filler = parts.length === 2 ? Math.max(0, 8 - head.length - tail.length) : 0;
  const groups = [...head, ...Array(filler).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  let out = "";
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    out += group.padStart(4, "0");
  }
  return out;
}

/** Demo-only prefix test (IPv4 exact, IPv6 nibble-aligned). */
function ipInCidr(ip: string, cidr: string): boolean {
  const [addr, prefixText] = cidr.split("/");
  const prefix = Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0) return false;
  if (cidr.includes(":")) {
    const ipHex = ipv6Hex(ip);
    const netHex = ipv6Hex(addr);
    if (!ipHex || !netHex) return false;
    const digits = Math.ceil(prefix / 4);
    return ipHex.slice(0, digits) === netHex.slice(0, digits);
  }
  const ipInt = ipv4ToInt(ip);
  const netInt = ipv4ToInt(addr);
  if (ipInt === null || netInt === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) >>> 0 === (netInt & mask) >>> 0;
}

function toResolved(target: string, route: RouteEntry): ResolvedRoute {
  return {
    target,
    interfaceIndex: route.interfaceIndex,
    interfaceAlias: route.interfaceAlias,
    nextHop: route.nextHop,
    destinationPrefix: route.destination,
    routeMetric: route.metric,
    protocol: route.protocol,
  };
}

function resolveDemo(target: string): ResolvedRoute | null {
  let best: RouteEntry | null = null;
  let bestPrefix = -1;
  if (target.includes(":")) {
    const targetHex = ipv6Hex(target);
    if (!targetHex) return null;
    for (const route of demoRoutes) {
      if (route.family !== "IPv6") continue;
      const [addr, prefixStr] = route.destination.split("/");
      const addrHex = ipv6Hex(addr);
      const prefix = Number(prefixStr);
      if (!addrHex || !Number.isInteger(prefix)) continue;
      const digits = Math.ceil(prefix / 4);
      if (targetHex.slice(0, digits) !== addrHex.slice(0, digits)) continue;
      if (prefix > bestPrefix || (prefix === bestPrefix && best && route.metric < best.metric)) {
        best = route;
        bestPrefix = prefix;
      }
    }
    return best ? toResolved(target, best) : null;
  }
  const targetInt = ipv4ToInt(target);
  if (targetInt === null) return null;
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
  return best ? toResolved(target, best) : null;
}

function demoUpsertHistory(
  destination: string,
  interfaceIndex: number,
  nextHop: string,
  metric: number,
  persistent: boolean,
  enabled: boolean,
): RouteHistoryEntry {
  const key = routeId(destination, interfaceIndex, nextHop);
  const existing = demoRouteHistory.find((h) => routeId(h.destination, h.interfaceIndex, h.nextHop) === key);
  const now = new Date().toISOString();
  if (existing) {
    existing.metric = metric;
    existing.persistent = persistent;
    existing.enabled = enabled;
    existing.updatedAt = now;
    return existing;
  }
  const entry: RouteHistoryEntry = {
    id: Math.random().toString(16).slice(2, 10).padEnd(8, "0").slice(0, 8),
    family: destination.includes(":") ? "IPv6" : "IPv4",
    destination,
    nextHop,
    interfaceIndex,
    interfaceAlias: adapterAlias(interfaceIndex),
    interfaceGuid: adapterGuid(interfaceIndex),
    metric,
    persistent,
    enabled,
    createdAt: now,
    updatedAt: now,
  };
  demoRouteHistory.push(entry);
  return entry;
}

function demoRemoveHistory(destination: string, interfaceIndex: number, nextHop: string) {
  for (let i = demoRouteHistory.length - 1; i >= 0; i--) {
    const h = demoRouteHistory[i];
    const same = h.destination === destination && h.interfaceIndex === interfaceIndex && (!nextHop || h.nextHop === nextHop);
    if (same) demoRouteHistory.splice(i, 1);
  }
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
  if (log) demoUpsertHistory(dest, input.interfaceIndex, nextHop, entry.metric, entry.persistent, true);
  if (log) {
    demoLog(
      "routes.add",
      `dest=${dest} if=${input.interfaceIndex} nextHop=${nextHop} metric=${entry.metric} persistent=${input.persistent}`,
      `netroute.cmd routes add -Destination ${dest} -InterfaceIndex ${input.interfaceIndex} -NextHop ${nextHop} -Metric ${entry.metric} -Persistent ${onOff(input.persistent)}`,
      [`New-NetRoute -DestinationPrefix ${dest} -InterfaceIndex ${input.interfaceIndex} -NextHop ${nextHop} -RouteMetric ${entry.metric} -PolicyStore ActiveStore`],
    );
  }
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
  if (log) demoRemoveHistory(route.destination, route.interfaceIndex, route.nextHop);
  if (log) {
    demoLog(
      "routes.delete",
      `dest=${route.destination} if=${route.interfaceIndex} nextHop=${route.nextHop}`,
      `netroute.cmd routes delete -Destination ${route.destination} -InterfaceIndex ${route.interfaceIndex} -NextHop ${route.nextHop} -Persistent ${onOff(route.persistent)}`,
      [`Remove-NetRoute -DestinationPrefix ${route.destination} -InterfaceIndex ${route.interfaceIndex} -NextHop ${route.nextHop} -AddressFamily ${route.family} -Confirm:$false`],
    );
  }
  return before - demoRoutes.length;
}

/** Demo `routes disable`: the route leaves the live table but stays in history (enabled=false). */
function demoDisableRoute(route: RouteEntry, force: boolean): { destination: string; history: RouteHistoryEntry[] } {
  const target = demoRoutes.find((r) => r.id === route.id) ?? route;
  const metric = target.metric;
  const persistent = target.persistent;
  demoDeleteRoute(target, force, false);
  demoUpsertHistory(target.destination, target.interfaceIndex, target.nextHop, metric, persistent, false);
  demoLog(
    "routes.disable",
    `dest=${target.destination} if=${target.interfaceIndex} nextHop=${target.nextHop} metric=${metric}`,
    `netroute.cmd routes disable -Destination ${target.destination} -InterfaceIndex ${target.interfaceIndex} -NextHop ${target.nextHop} -Persistent ${onOff(persistent)}${force ? " -Force" : ""}`,
    [`Remove-NetRoute -DestinationPrefix ${target.destination} -InterfaceIndex ${target.interfaceIndex} -NextHop ${target.nextHop} -AddressFamily ${target.family} -Confirm:$false`],
  );
  return { destination: target.destination, history: clone(demoRouteHistory) };
}

/** Demo `routes enable`: re-adds the stored route and marks the history entry enabled. */
function demoEnableRoute(entry: RouteHistoryEntry): { route: RouteEntry; history: RouteHistoryEntry[] } {
  const target = demoRouteHistory.find((h) => h.id === entry.id);
  if (!target) throw new Error(`Route history not found: ${entry.id}`);
  const route = demoAddRoute(
    {
      family: target.family,
      destination: target.destination,
      nextHop: target.nextHop,
      interfaceIndex: target.interfaceIndex,
      metric: target.metric,
      persistent: target.persistent,
    },
    false,
  );
  target.enabled = true;
  target.updatedAt = new Date().toISOString();
  demoLog(
    "routes.enable",
    `id=${target.id} dest=${target.destination} if=${target.interfaceIndex} nextHop=${target.nextHop} metric=${target.metric}`,
    `netroute.cmd routes enable -Id ${target.id}`,
    [`New-NetRoute -DestinationPrefix ${target.destination} -InterfaceIndex ${target.interfaceIndex} -NextHop ${target.nextHop} -RouteMetric ${target.metric} -PolicyStore ActiveStore`],
  );
  return { route, history: clone(demoRouteHistory) };
}

/** Demo `routes forget`: drops the history record (and the live route while it is enabled). */
function demoForgetHistory(entry: RouteHistoryEntry): number {
  const idx = demoRouteHistory.findIndex((h) => h.id === entry.id);
  if (idx < 0) return 0;
  const target = demoRouteHistory[idx];
  let removedRoutes = 0;
  if (target.enabled) {
    const route = demoRoutes.find((r) => r.id === routeId(target.destination, target.interfaceIndex, target.nextHop));
    if (route) removedRoutes += demoDeleteRoute(route, true, false);
  }
  demoRouteHistory.splice(idx, 1);
  demoLog(
    "routes.forget",
    `id=${target.id} dest=${target.destination} removedRoutes=${removedRoutes}`,
    `netroute.cmd routes forget -Id ${target.id}`,
  );
  return 1;
}

function demoApplyRules(): ApplyResult {
  const beforeRules = clone(demoRules);
  const beforeRoutes = clone(demoRoutes);
  const applied: ApplyResult["applied"] = [];
  const errors: ApplyResult["errors"] = [];
  const diff: ApplyDiff[] = [];
  const addedIds: string[] = [];
  const seen = new Set<string>();
  const applySteps: string[] = [];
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
      applySteps.push(`Resolve-DnsName -Name ${rule.match} -Type A`);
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
        applySteps.push(`New-NetRoute -DestinationPrefix ${dest} -InterfaceIndex ${adapter.id} -NextHop ${entry.nextHop} -RouteMetric ${effectiveMetric} -PolicyStore ActiveStore`);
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
    demoLog("rules.apply", `success=false rolledBack=true errors=${errors.length}`, "netroute.cmd rules apply", applySteps);
    return { success: false, rolledBack: true, applied: [], errors, diff };
  }
  demoLog("rules.apply", `success=true applied=${applied.length}`, "netroute.cmd rules apply", applySteps);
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
  demoLog("rules.clear", `removedRoutes=${removed}`, "netroute.cmd rules clear", [...keys].map((key) => {
    const [dest, ifIndex, nextHop] = key.split("|");
    return `Remove-NetRoute -DestinationPrefix ${dest} -InterfaceIndex ${ifIndex} -NextHop ${nextHop} -Confirm:$false`;
  }));
  return removed;
}

function demoRefreshRules(): DomainRefreshResult {
  const changed: DomainRefreshResult["changed"] = [];
  const errors: DomainRefreshResult["errors"] = [];
  for (let index = 0; index < demoRules.length; index++) {
    const rule = demoRules[index];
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
        // Same effective metric as demoApplyRules: the rule metric plus the rule's index.
        const entry = demoAddRoute({ family, destination: dest, nextHop: nh, interfaceIndex: ifIndex, metric: rule.metric + index, persistent: false }, false);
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
  demoLog("rules.refresh", `changed=${changed.length}`, "netroute.cmd rules refresh", changed.map((c) => `Resolve-DnsName -Name ${c.domain} -Type A`));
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
// Demo backend: rule editing, rule test mode and the elevated CLI dispatcher.
// ---------------------------------------------------------------------------

function demoUpdateRule(id: string, input: RuleInput): BindRule {
  const ruleId = id.trim();
  const rule = demoRules.find((r) => r.id === ruleId);
  if (!rule) throw new Error(`Rule not found: ${ruleId}`);
  if (input.matchType === "cidr") {
    const parsed = parseDestination(input.match);
    if (!parsed.ok) throw new Error(parsed.error ?? "网段格式不正确");
  }
  if (!demoAdapters.some((a) => a.id === input.interfaceIndex)) throw new Error("请选择有效的出站网卡");
  // Editing a rule invalidates its managed routes: they are removed and `applied` is cleared.
  const steps: string[] = [];
  for (const key of rule.applied) {
    const idx = demoRoutes.findIndex((r) => r.id === key);
    if (idx >= 0) {
      const [dest, ifIndex, nextHop] = key.split("|");
      steps.push(`Remove-NetRoute -DestinationPrefix ${dest} -InterfaceIndex ${ifIndex} -NextHop ${nextHop} -Confirm:$false`);
      demoRoutes.splice(idx, 1);
    }
  }
  rule.applied = [];
  if (rule.matchType !== input.matchType || rule.match !== input.match.trim()) {
    // The old DNS answers belong to the old match; drop them until the next apply/refresh.
    rule.resolvedIps = [];
    rule.lastTtl = 0;
    rule.lastResolvedAt = "";
  }
  rule.name = input.name.trim() || input.match.trim();
  rule.matchType = input.matchType;
  rule.match = input.match.trim();
  rule.interfaceIndex = input.interfaceIndex;
  rule.interfaceAlias = adapterAlias(input.interfaceIndex);
  rule.interfaceGuid = adapterGuid(input.interfaceIndex);
  rule.nextHop = input.nextHop.trim();
  rule.metric = input.metric;
  demoLog(
    "rules.update",
    `id=${ruleId} name=${rule.name} matchType=${rule.matchType} match=${rule.match} if=${rule.interfaceIndex} removedRoutes=${steps.length}`,
    `netroute.cmd rules update -Id ${ruleId} -Name '${rule.name}' -MatchType ${rule.matchType} -Match ${rule.match} -InterfaceIndex ${rule.interfaceIndex} -NextHop '${rule.nextHop}' -Metric ${rule.metric}`,
    steps,
  );
  return clone(rule);
}

function demoTestRuleTarget(target: string): RuleTestResult {
  const value = target.trim();
  const isDomain = ipv4ToInt(value) === null && !value.includes(":");
  const resolvedIps = isDomain ? (demoDns[value] ?? []).map((r) => ({ ip: r.ip, ttl: r.ttl })) : [{ ip: value, ttl: 0 }];
  const matches: RuleTestMatch[] = [];
  demoRules.forEach((rule, index) => {
    if (!rule.enabled) return;
    let hit = false;
    if (rule.matchType === "domain") {
      const pattern = rule.match.toLowerCase();
      if (isDomain) {
        const lowered = value.toLowerCase();
        hit = lowered === pattern || lowered.endsWith(`.${pattern}`);
      } else {
        hit = rule.resolvedIps.includes(value);
      }
    } else {
      hit = resolvedIps.some((rec) => ipInCidr(rec.ip, rule.match));
    }
    if (!hit) return;
    matches.push({
      ruleId: rule.id,
      name: rule.name,
      matchType: rule.matchType,
      match: rule.match,
      interfaceIndex: rule.interfaceIndex,
      interfaceAlias: rule.interfaceAlias,
      nextHop: rule.nextHop,
      metric: rule.metric,
      priority: index + 1,
      applied: [...rule.applied],
    });
  });
  const ipRoutes: RuleTestRoute[] = resolvedIps.map((rec) => {
    const route = resolveDemo(rec.ip);
    return {
      ip: rec.ip,
      ttl: rec.ttl,
      destination: route?.destinationPrefix ?? null,
      interfaceIndex: route?.interfaceIndex ?? null,
      interfaceAlias: route?.interfaceAlias ?? "",
      nextHop: route?.nextHop ?? "",
      metric: route?.routeMetric ?? null,
      protocol: route?.protocol ?? "",
    };
  });
  const matched = matches[0] ?? null;
  const effective = !!matched && ipRoutes.length > 0 && ipRoutes.every((r) => r.interfaceIndex === matched.interfaceIndex);
  return { target: value, isDomain, resolvedIps, matched, matches, ipRoutes, effective };
}

/** Splits a core CLI argument list into `-Flag value` pairs plus switches. */
function parseCoreArgs(args: string[]): { command: string; action: string; values: Record<string, string>; switches: Set<string> } {
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const key = arg.replace(/^-+/, "").toLowerCase();
    const next = args[i + 1];
    if (key === "json" || key === "force" || next === undefined) {
      switches.add(key);
      continue;
    }
    values[key] = next;
    i++;
  }
  return {
    command: values["command"] ?? positional[0] ?? "",
    action: values["action"] ?? positional[1] ?? "",
    values,
    switches,
  };
}

/**
 * Demo CLI dispatcher: replays an elevated op from its core args against the demo
 * backend, so the demo elevation flow behaves like the Windows one.
 */
async function demoRunCore(args: string[]): Promise<any> {
  const { command, action, values, switches } = parseCoreArgs(args);
  const ifIndex = Number(values["interfaceindex"] ?? 0);
  const metric = values["metric"] === undefined ? null : Number(values["metric"]);
  const destination = values["destination"] ?? "";
  switch (`${command}.${action}`) {
    case "routes.add": {
      const route = demoAddRoute({
        family: destination.includes(":") ? "IPv6" : "IPv4",
        destination,
        nextHop: values["nexthop"] ?? "",
        interfaceIndex: ifIndex,
        metric: metric ?? 25,
        persistent: values["persistent"] === "1",
      });
      return { ok: true, route };
    }
    case "routes.update": {
      const oldDestination = values["olddestination"] ?? destination;
      const oldIfIndex = Number(values["oldinterfaceindex"] ?? ifIndex);
      const oldRoute = demoRoutes.find((r) => r.destination === oldDestination && r.interfaceIndex === oldIfIndex);
      if (!oldRoute) throw new Error("未找到要更新的路由");
      demoRemoveHistory(oldRoute.destination, oldRoute.interfaceIndex, oldRoute.nextHop);
      demoDeleteRoute(oldRoute, true, false);
      const route = demoAddRoute({
        family: destination.includes(":") ? "IPv6" : "IPv4",
        destination,
        nextHop: values["nexthop"] ?? "",
        interfaceIndex: ifIndex,
        metric: metric ?? 25,
        persistent: values["persistent"] === "1",
      });
      return { ok: true, route };
    }
    case "routes.delete": {
      const nextHop = values["nexthop"] ?? "";
      const route = demoRoutes.find(
        (r) => r.destination === destination && r.interfaceIndex === ifIndex && (!nextHop || r.nextHop === nextHop),
      );
      if (!route) throw new Error("未找到要删除的路由");
      const removed = demoDeleteRoute(route, switches.has("force"));
      return { ok: true, removed, destination };
    }
    case "routes.disable": {
      const nextHop = values["nexthop"] ?? "";
      const route = demoRoutes.find(
        (r) => r.destination === destination && r.interfaceIndex === ifIndex && (!nextHop || r.nextHop === nextHop),
      );
      if (!route) throw new Error("未找到要停用的路由");
      const res = demoDisableRoute(route, switches.has("force"));
      return { ok: true, disabled: true, ...res };
    }
    case "routes.enable": {
      const id = values["id"] ?? "";
      const entry = demoRouteHistory.find((h) => h.id === id);
      if (!entry) throw new Error(`Route history not found: ${id}`);
      return { ok: true, ...demoEnableRoute(entry) };
    }
    case "routes.forget": {
      const id = values["id"] ?? "";
      const entry = demoRouteHistory.find((h) => h.id === id);
      const removed = entry ? demoForgetHistory(entry) : 0;
      return { ok: true, removed, missing: removed === 0, history: clone(demoRouteHistory) };
    }
    case "routes.restore": {
      const res = await restoreSnapshot();
      return { ok: true, ...res };
    }
    case "adapters.set-metric": {
      const automatic = values["automatic"] === "1";
      const family = (values["family"] || "IPv4") as "IPv4" | "IPv6" | "Both";
      await setAdapterMetric(ifIndex, automatic ? null : metric, family);
      return { ok: true, updated: { interfaceIndex: ifIndex, family, automatic, metric } };
    }
    case "adapters.set-dns": {
      await setAdapterDns(ifIndex, (values["dns"] ?? "").split(",").filter(Boolean), values["suffix"] ?? "");
      return { ok: true, updated: { interfaceIndex: ifIndex } };
    }
    case "rules.apply": {
      const res = demoApplyRules();
      return { ok: true, ...res };
    }
    case "rules.refresh": {
      const res = demoRefreshRules();
      return { ok: true, ...res };
    }
    case "rules.clear":
      return { ok: true, removedRoutes: demoClearRules() };
    case "rules.update": {
      const rule = demoUpdateRule(values["id"] ?? "", {
        name: values["name"] ?? "",
        matchType: (values["matchtype"] ?? "domain") as "cidr" | "domain",
        match: values["match"] ?? "",
        interfaceIndex: ifIndex,
        nextHop: values["nexthop"] ?? "",
        metric: metric ?? 10,
      });
      return { ok: true, rule, rules: clone(demoRules) };
    }
    case "rules.delete": {
      const removedRoutes = await deleteRule(values["id"] ?? "");
      return { ok: true, removedRoutes, missing: removedRoutes === 0 && !demoRules.some((r) => r.id === values["id"]) };
    }
    case "lock.add": {
      const route = demoRoutes.find((r) => r.id === routeId(destination, ifIndex, values["nexthop"] ?? ""));
      if (!route) throw new Error("未找到要锁定的路由");
      const entry = await lockRoute(route);
      return { ok: true, entry };
    }
    case "lock.remove": {
      const route = demoRoutes.find((r) => r.destination === destination && r.interfaceIndex === ifIndex);
      if (!route) throw new Error("未找到要解锁的路由");
      const removed = await unlockRoute(route);
      return { ok: true, removed, destination };
    }
    case "lock.reconcile": {
      const result = await reconcileLocks();
      return { ok: true, result };
    }
    default:
      throw new Error(`演示模式不支持的操作：${command} ${action}`);
  }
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

/** Routes that were added through NetRoute and can be enabled/disabled at any time. */
export async function listRouteHistory(): Promise<RouteHistoryEntry[]> {
  if (isWindows) {
    const res = await runCore(["-Command", "routes", "-Action", "history"]);
    return (res.history ?? []) as RouteHistoryEntry[];
  }
  return clone(demoRouteHistory);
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
    const res = await runCore(routeAddArgs(input));
    return res.route as RouteEntry;
  }
  const parsed = parseDestination(input.destination);
  if (!demoAdmin && parsed.ok && parsed.cidr === "192.0.2.0/24") throw adminRequiredError();
  return demoAddRoute(input);
}

export async function updateRoute(oldRoute: RouteEntry, input: RouteInput): Promise<RouteEntry> {
  if (isWindows) {
    const res = await runCore(routeUpdateArgs(oldRoute, input));
    return res.route as RouteEntry;
  }
  demoDeleteRoute(oldRoute, true);
  return demoAddRoute(input);
}

export async function deleteRoute(route: RouteEntry, force = false): Promise<number> {
  if (isWindows) {
    const res = await runCore(routeDeleteArgs(route, force));
    return Number(res.removed ?? 1);
  }
  return demoDeleteRoute(route, force);
}

/** Removes the route from the live table but keeps it in history so it can be re-enabled. */
export async function disableRoute(
  route: RouteEntry,
  force = false,
): Promise<{ destination: string; history: RouteHistoryEntry[] }> {
  if (isWindows) {
    const res = await runCore(routeDisableArgs(route, force));
    return {
      destination: String(res.destination ?? route.destination),
      history: (res.history ?? []) as RouteHistoryEntry[],
    };
  }
  return demoDisableRoute(route, force);
}

/** Re-adds a route stored in history and marks it enabled. */
export async function enableRoute(
  entry: RouteHistoryEntry,
): Promise<{ route: RouteEntry; history: RouteHistoryEntry[] }> {
  if (isWindows) {
    const res = await runCore(routeEnableArgs(entry));
    return { route: res.route as RouteEntry, history: (res.history ?? []) as RouteHistoryEntry[] };
  }
  return demoEnableRoute(entry);
}

/** Forgets a history record; while the entry is enabled its live route is deleted too. */
export async function forgetRouteHistory(entry: RouteHistoryEntry): Promise<number> {
  if (isWindows) {
    const res = await runCore(routeForgetArgs(entry));
    return Number(res.removed ?? 0);
  }
  return demoForgetHistory(entry);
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
  demoLog(
    "rules.add",
    `id=${rule.id} matchType=${rule.matchType} match=${rule.match} if=${rule.interfaceIndex}`,
    `netroute.cmd rules add -Name '${rule.name}' -MatchType ${rule.matchType} -Match ${rule.match} -InterfaceIndex ${rule.interfaceIndex} -NextHop '${rule.nextHop}' -Metric ${rule.metric}`,
  );
  return clone(rule);
}

/** Edits a rule in place. Its managed routes are removed, so 应用规则 has to be run again. */
export async function updateRule(id: string, input: RuleInput): Promise<BindRule> {
  if (isWindows) {
    const res = await runCore(rulesUpdateArgs(id, input));
    return res.rule as BindRule;
  }
  return demoUpdateRule(id, input);
}

/** Deletes a rule; a rule that is already gone is not an error (returns 0). */
export async function deleteRule(id: string): Promise<number> {
  if (isWindows) {
    const res = await runCore(rulesDeleteArgs(id));
    return Number(res.removedRoutes ?? 0);
  }
  const ruleId = id.trim();
  const idx = demoRules.findIndex((r) => r.id === ruleId);
  if (idx < 0) {
    demoLog("rules.delete", `id=${ruleId} removedRoutes=0 missing=true`, `netroute.cmd rules delete -Id ${ruleId}`);
    return 0;
  }
  let removed = 0;
  for (const key of demoRules[idx].applied) {
    const route = demoRoutes.find((r) => r.id === key);
    if (route) removed += demoDeleteRoute(route, true, false);
  }
  demoRules.splice(idx, 1);
  demoLog("rules.delete", `id=${ruleId} removedRoutes=${removed}`, `netroute.cmd rules delete -Id ${ruleId}`);
  return removed;
}

/** Read-only rule test: resolves the target and shows which rule (and route) would win. */
export async function testRuleTarget(target: string): Promise<RuleTestResult> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "test", "-Target", target.trim()]);
    return res.result as RuleTestResult;
  }
  return demoTestRuleTarget(target);
}

export async function toggleRule(id: string): Promise<BindRule> {
  if (isWindows) {
    const res = await runCore(["-Command", "rules", "-Action", "toggle", "-Id", id]);
    return res.rule as BindRule;
  }
  const rule = demoRules.find((r) => r.id === id);
  if (!rule) throw new Error("未找到该规则");
  rule.enabled = !rule.enabled;
  demoLog("rules.toggle", `id=${id} enabled=${rule.enabled}`, `netroute.cmd rules toggle -Id ${id}`);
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
    demoLog("rules.reorder", `id=${id} direction=${direction}`, `netroute.cmd rules reorder -Id ${id} -Direction ${direction}`);
  }
  return clone(demoRules);
}

export async function applyRules(): Promise<ApplyResult> {
  if (isWindows) {
    const res = await runCore(rulesApplyArgs());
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
    const res = await runCore(rulesRefreshArgs());
    return { changed: res.changed ?? [], errors: res.errors ?? [] };
  }
  return demoRefreshRules();
}

export async function clearAppliedRules(): Promise<number> {
  if (isWindows) {
    const res = await runCore(rulesClearArgs());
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

/** One core call for the whole refresh: adapters, routes, rules, lock state, audit and report. */
export async function snapshot(): Promise<CoreSnapshot> {
  if (isWindows) {
    const res = await runCore(["-Command", "snapshot"]);
    const snap = (res.snapshot ?? {}) as Partial<CoreSnapshot>;
    return {
      adapters: (snap.adapters ?? []) as Adapter[],
      routes: (snap.routes ?? []) as RouteEntry[],
      rules: (snap.rules ?? []) as BindRule[],
      conflicts: (snap.conflicts ?? []) as RuleConflict[],
      locked: (snap.locked ?? []) as LockedRoute[],
      lockStatus: (snap.lockStatus ?? null) as LockStatus | null,
      audit: (snap.audit ?? []) as AuditEntry[],
      routeHistory: (snap.routeHistory ?? []) as RouteHistoryEntry[],
      report: snap.report as DoctorReport,
    };
  }
  return demoCoreSnapshot();
}

function demoCoreSnapshot(): CoreSnapshot {
  return {
    adapters: clone(demoAdapters),
    routes: clone(demoRoutes),
    rules: clone(demoRules),
    conflicts: detectRuleConflicts(demoRules),
    locked: demoLockedRoutes(),
    lockStatus: clone(demoLockStatus),
    audit: clone(demoAudit.slice(-50).reverse()),
    routeHistory: clone(demoRouteHistory),
    report: demoDiagnose(),
  };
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
    const res = await runCore(snapshotRestoreArgs());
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
  demoLog(
    "routes.restore",
    `addedRoutes=${added} rules=${demoRules.length}`,
    `netroute.cmd routes restore -Path '内存快照 ${demoSnapshot.createdAt}'`,
  );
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
    await runCore(adapterMetricArgs(interfaceIndex, metric, family));
    return;
  }
  const adapter = demoAdapters.find((a) => a.id === interfaceIndex);
  if (!adapter) throw new Error("网卡不存在");
  if (metric === null) return;
  if (family === "IPv4" || family === "Both") adapter.metric = metric;
  if (family === "IPv6" || family === "Both") adapter.metric6 = metric;
  const families = family === "Both" ? ["IPv4", "IPv6"] : [family];
  demoLog(
    "adapters.set-metric",
    `interface=${interfaceIndex} family=${family} metric=${metric}`,
    `netroute.cmd adapters set-metric -InterfaceIndex ${interfaceIndex} -Family ${family} -Metric ${metric}`,
    families.map((fam) => `Set-NetIPInterface -InterfaceIndex ${interfaceIndex} -AddressFamily ${fam} -AutomaticMetric Disabled -InterfaceMetric ${metric}`),
  );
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
    const res = await runCore(lockAddArgs(route));
    return res.entry as LockedRoute;
  }
  const target = demoRoutes.find((r) => r.id === route.id);
  if (!target) throw new Error("未找到要锁定的路由");
  target.locked = true;
  demoLog(
    "lock.add",
    `dest=${target.destination} if=${target.interfaceIndex} nextHop=${target.nextHop}`,
    `netroute.cmd lock add -Destination ${target.destination} -InterfaceIndex ${target.interfaceIndex} -NextHop ${target.nextHop} -Metric ${target.metric} -Persistent ${onOff(target.persistent)}`,
    [`New-NetRoute -DestinationPrefix ${target.destination} -InterfaceIndex ${target.interfaceIndex} -NextHop ${target.nextHop} -RouteMetric ${target.metric} -PolicyStore ActiveStore`],
  );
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
    const res = await runCore(lockRemoveArgs(route));
    return Number(res.removed ?? 0);
  }
  const target = demoRoutes.find((r) => r.id === route.id);
  if (!target) throw new Error("未找到要解锁的路由");
  target.locked = false;
  demoLog("lock.remove", `dest=${target.destination} if=${target.interfaceIndex}`, `netroute.cmd lock remove -Destination ${target.destination} -InterfaceIndex ${target.interfaceIndex} -NextHop ${target.nextHop}`);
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
    const res = await runCore(lockReconcileArgs());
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
  demoLog("lock.reconcile", `ok=${ok} relocked=${relocked.length} errors=${errors.length}`, "netroute.cmd lock reconcile");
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
        [
          "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
          ...withStateDir(["-Command", "lock", "-Action", "watch", "-Interval", "4"]), "-Json",
        ],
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
    await runCore(adapterDnsArgs(interfaceIndex, dns, suffix));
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
  demoLog(
    "adapters.set-dns",
    `interface=${interfaceIndex} dns=${dns.join(",")} suffix=${suffix}`,
    `netroute.cmd adapters set-dns -InterfaceIndex ${interfaceIndex} -Dns ${dns.join(",")} -Suffix '${suffix}'`,
    [
      ...(dns.length > 0
        ? [`Set-DnsClientServerAddress -InterfaceIndex ${interfaceIndex} -ServerAddresses ${dns.join(",")}`]
        : [`Set-DnsClientServerAddress -InterfaceIndex ${interfaceIndex} -ResetServerAddresses`]),
      `Set-DnsClient -InterfaceIndex ${interfaceIndex} -ConnectionSpecificSuffix '${suffix}'`,
    ],
  );
}

export async function exportRoutes(format: "script" | "csv" | "json"): Promise<{ path: string; format: string }> {
  if (isWindows) {
    const res = await runCore(["-Command", "routes", "-Action", "export", "-Format", format]);
    return { path: String(res.path), format: String(res.format ?? format) };
  }
  const name = format === "script" ? "netroute-routes.cmd" : format === "csv" ? "netroute-routes.csv" : "netroute-export.json";
  demoLog("routes.export", `format=${format} path=${name}`, `netroute.cmd routes export -Format ${format} -Path ${name}`);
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
