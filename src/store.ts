import { batch, Notifications, setColorScheme, signal } from "nsh";
import { promptForUpdate } from "nsh/updater";
import * as api from "./api";
import { detectRuleConflicts } from "./conflicts";
import type {
  Adapter,
  ApplyDiff,
  ApplyResult,
  AuditEntry,
  BindRule,
  DoctorReport,
  DomainRefreshResult,
  LockStatus,
  LockWatchEvent,
  LockedRoute,
  NettestResult,
  RouteEntry,
  RouteInput,
  RuleConflict,
  RuleInput,
} from "./types";

export type PageId = "dashboard" | "adapters" | "routes" | "rules" | "diagnose";
export type SchemePreference = "system" | "light" | "dark";

export interface ToastMessage {
  id: number;
  kind: "success" | "error" | "info";
  text: string;
}

const page = signal<PageId>("dashboard");
const adapters = signal<Adapter[]>([]);
const routes = signal<RouteEntry[]>([]);
const rules = signal<BindRule[]>([]);
const report = signal<DoctorReport | null>(null);
const loading = signal(true);
const busy = signal<string | null>(null);
const toast = signal<ToastMessage | null>(null);
const scheme = signal<SchemePreference>("system");
const lockedRoutes = signal<LockedRoute[]>([]);
const lockStatus = signal<LockStatus | null>(null);
const lockWatcherActive = signal(false);
const audit = signal<AuditEntry[]>([]);
const nettestResult = signal<NettestResult | null>(null);
const lastApplyDiff = signal<ApplyDiff[]>([]);
const lastExportPath = signal<string | null>(null);

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let watchHandle: api.LockWatcherHandle | null = null;
let watchWanted = false;
let watchRestartTimer: ReturnType<typeof setTimeout> | null = null;

function notify(kind: ToastMessage["kind"], text: string) {
  toast.set({ id: Date.now(), kind, text });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.set(null), 4500);
}

async function systemNotify(title: string, body: string, id: string): Promise<void> {
  try {
    await Notifications.show({ id, title, body });
  } catch {
    // notifications unavailable (web preview / headless) — toast still shows it
  }
}

export const currentPage = () => page();
export const allAdapters = () => adapters();
export const allRoutes = () => routes();
export const allRules = () => rules();
export const doctorReport = () => report();
export const isLoading = () => loading();
export const busyLabel = () => busy();
export const currentToast = () => toast();
export const colorScheme = () => scheme();
export const isDemo = () => !api.isWindows;
export const allLocked = () => lockedRoutes();
export const currentLockStatus = () => lockStatus();
export const isLockWatcherActive = () => lockWatcherActive();
export const isWindowsRuntime = () => api.isWindows;
export const ruleConflicts = (): RuleConflict[] => detectRuleConflicts(rules());
export const auditLog = () => audit();
export const currentNettest = () => nettestResult();
export const applyDiff = () => lastApplyDiff();
export const exportedPath = () => lastExportPath();

export function go(next: PageId) {
  page.set(next);
}

export function dismissToast() {
  toast.set(null);
}

export function setScheme(next: SchemePreference) {
  scheme.set(next);
  setColorScheme(next);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stopLockWatcher(): void {
  watchWanted = false;
  if (watchRestartTimer) {
    clearTimeout(watchRestartTimer);
    watchRestartTimer = null;
  }
  if (watchHandle) {
    try {
      watchHandle.stop();
    } catch {
      // already stopped
    }
    watchHandle = null;
  }
  lockWatcherActive.set(false);
}

function handleLockEvent(event: LockWatchEvent): void {
  switch (event.type) {
    case "started":
      lockWatcherActive.set(true);
      break;
    case "stopped":
      stopLockWatcher();
      void refreshLockState();
      break;
    case "relocked": {
      const reason = event.reason === "missing" ? "路由丢失" : "metric 漂移";
      notify("success", `已重新锁定 ${event.destination}（${reason}）`);
      void systemNotify("NetRoute 已重新锁定路由", `${event.destination} → ${event.nextHop}（${reason}）`, "lock-relocked");
      void refreshLockState();
      break;
    }
    case "error": {
      notify("error", `路由锁定失败：${event.destination} — ${event.message}`);
      void systemNotify("NetRoute 路由锁定失败", `${event.destination}：${event.message}`, `lock-error-${event.key}`);
      const prev = lockStatus();
      lockStatus.set({
        at: event.at,
        ok: false,
        lockedCount: prev?.lockedCount ?? lockedRoutes().length,
        relocked: 0,
        errors: (prev?.errors ?? 0) + 1,
        message: `锁定失败：${event.destination}`,
      });
      break;
    }
    case "recovered":
      notify("success", "锁定路由已恢复");
      void systemNotify("NetRoute 锁定路由已恢复", event.message, "lock-recovered");
      void refreshLockState();
      break;
    case "heartbeat": {
      const prev = lockStatus();
      lockStatus.set({
        at: event.at,
        ok: event.ok,
        lockedCount: event.locked,
        relocked: prev?.relocked ?? 0,
        errors: event.errors,
        message: event.ok
          ? (prev?.message ?? "全部锁定路由正常")
          : `锁定失败：${event.errors} 条路由未能恢复`,
      });
      break;
    }
  }
}

function handleLockExit(result: { code?: number | null; signal?: string | null; error?: string | null }): void {
  watchHandle = null;
  lockWatcherActive.set(false);
  if (!watchWanted || lockedRoutes().length === 0) return;
  const reason = result.error ?? `退出码 ${result.code ?? "未知"}`;
  notify("error", `路由锁定守护中断（${reason}），5 秒后重试`);
  void systemNotify("NetRoute 锁定守护中断", `后台守护进程已退出（${reason}），正在尝试重启。`, "lock-watcher-exit");
  if (watchRestartTimer) clearTimeout(watchRestartTimer);
  watchRestartTimer = setTimeout(() => {
    watchRestartTimer = null;
    if (watchWanted && lockedRoutes().length > 0) syncLockWatcher();
  }, 5000);
}

function syncLockWatcher(): void {
  if (!api.isWindows) return;
  if (lockedRoutes().length === 0) {
    stopLockWatcher();
    return;
  }
  if (watchHandle) return;
  watchWanted = true;
  const handle = api.watchLocks(handleLockEvent, handleLockExit);
  if (handle) {
    watchHandle = handle;
    lockWatcherActive.set(true);
  }
}

async function refreshLockState(): Promise<void> {
  const res = await api.listLocked();
  batch(() => {
    lockedRoutes.set(res.locked);
    lockStatus.set(res.status);
  });
  syncLockWatcher();
}

async function loadCore(): Promise<void> {
  const [nextAdapters, nextRoutes, nextRules, nextReport, nextLocked, nextAudit] = await Promise.all([
    api.listAdapters(),
    api.listRoutes(),
    api.listRules(),
    api.diagnose(),
    api.listLocked(),
    api.listAudit(10),
  ]);
  batch(() => {
    adapters.set(nextAdapters);
    routes.set(nextRoutes);
    rules.set(nextRules);
    report.set(nextReport);
    lockedRoutes.set(nextLocked.locked);
    lockStatus.set(nextLocked.status);
    audit.set(nextAudit);
  });
  syncLockWatcher();
}

export async function refreshAll(): Promise<void> {
  loading.set(true);
  try {
    await loadCore();
  } catch (error) {
    notify("error", `读取失败：${messageOf(error)}`);
  } finally {
    loading.set(false);
  }
}

async function withBusy<T>(label: string, action: () => Promise<T>): Promise<T | null> {
  if (busy()) return null;
  busy.set(label);
  try {
    return await action();
  } catch (error) {
    notify("error", messageOf(error));
    return null;
  } finally {
    busy.set(null);
  }
}

export async function createRoute(input: RouteInput): Promise<boolean> {
  const ok = await withBusy("正在添加路由…", async () => {
    await api.addRoute(input);
    await loadCore();
    return true;
  });
  if (ok) notify("success", `已添加路由 ${input.destination}`);
  return ok === true;
}

export async function editRoute(oldRoute: RouteEntry, input: RouteInput): Promise<boolean> {
  const ok = await withBusy("正在更新路由…", async () => {
    await api.updateRoute(oldRoute, input);
    await loadCore();
    return true;
  });
  if (ok) notify("success", `已更新路由 ${input.destination}`);
  return ok === true;
}

export async function removeRoute(route: RouteEntry, force = false): Promise<boolean> {
  const ok = await withBusy("正在删除路由…", async () => {
    await api.deleteRoute(route, force);
    await loadCore();
    return true;
  });
  if (ok) notify("success", `已删除路由 ${route.destination}`);
  return ok === true;
}

export async function createRule(input: RuleInput): Promise<boolean> {
  const ok = await withBusy("正在添加规则…", async () => {
    await api.addRule(input);
    await loadCore();
    return true;
  });
  if (ok) notify("success", "已添加绑定规则");
  return ok === true;
}

export async function removeRule(id: string): Promise<boolean> {
  const ok = await withBusy("正在删除规则…", async () => {
    const removed = await api.deleteRule(id);
    await loadCore();
    return removed;
  });
  if (ok !== null) notify("success", "已删除规则及其托管路由");
  return ok !== null;
}

export async function toggleRuleById(id: string): Promise<void> {
  await withBusy("正在切换规则…", async () => {
    await api.toggleRule(id);
    await loadCore();
    return true;
  });
}

export async function applyAllRules(): Promise<ApplyResult | null> {
  const result = await withBusy("正在应用规则…", async () => {
    const res = await api.applyRules();
    lastApplyDiff.set(res.diff ?? []);
    await loadCore();
    return res;
  });
  if (result) {
    if (!result.success) {
      notify("error", `应用失败，已整体回滚（${result.errors.length} 条错误）`);
      void systemNotify("NetRoute 规则应用失败", `已回滚全部变更：${result.errors.map((e) => `${e.name}: ${e.error}`).join("；")}`, "rules-apply-rollback");
    } else if (result.applied.length === 0) {
      notify("info", "没有可应用的启用规则");
    } else {
      const skipped = result.diff.filter((d) => d.action === "skip").length;
      notify("success", `已应用 ${result.applied.length} 条路由绑定${skipped > 0 ? `，${skipped} 条被高优先级规则覆盖` : ""}`);
    }
  }
  return result;
}

export async function reorderRuleAction(id: string, direction: "up" | "down"): Promise<void> {
  await withBusy("正在调整规则优先级…", async () => {
    await api.reorderRule(id, direction);
    await loadCore();
    return true;
  });
}

export async function refreshDomainRulesAction(): Promise<void> {
  const result = await withBusy("正在刷新域名解析…", async () => {
    const res = await api.refreshDomainRules();
    await loadCore();
    return res;
  });
  if (result) {
    if (result.errors.length > 0) notify("error", `域名刷新完成，但有 ${result.errors.length} 条失败`);
    else if (result.changed.length === 0) notify("info", "域名解析未变化");
    else notify("success", `已刷新 ${result.changed.length} 条域名规则`);
  }
}

export async function setAdapterDnsAction(interfaceIndex: number, dns: string[], suffix: string): Promise<boolean> {
  const ok = await withBusy("正在设置 DNS…", async () => {
    await api.setAdapterDns(interfaceIndex, dns, suffix);
    await loadCore();
    return true;
  });
  if (ok) notify("success", `已更新 #${interfaceIndex} 的 DNS 与后缀`);
  return ok === true;
}

export async function exportRoutesAction(format: "script" | "csv" | "json"): Promise<void> {
  const res = await withBusy("正在导出路由…", async () => api.exportRoutes(format));
  if (res) {
    lastExportPath.set(res.path);
    notify("success", `已导出 ${res.format.toUpperCase()}：${res.path}`);
  }
}

export async function runNettest(kind: NettestResult["kind"], target: string, port?: number): Promise<void> {
  const res = await withBusy("正在执行连通性测试…", async () => api.nettest(kind, target, port));
  if (res) {
    nettestResult.set(res);
    notify(res.success ? "success" : "error", res.summary);
  }
}

export async function clearRules(): Promise<void> {
  const removed = await withBusy("正在清除托管路由…", async () => {
    const count = await api.clearAppliedRules();
    await loadCore();
    return count;
  });
  if (removed !== null) notify("success", `已清除 ${removed} 条由规则创建的路由`);
}

export async function runDiagnose(target?: string): Promise<void> {
  await withBusy("正在诊断…", async () => {
    const next = await api.diagnose(target);
    report.set(next);
    return true;
  });
}

export async function saveSnapshotNow(): Promise<void> {
  const res = await withBusy("正在保存快照…", async () => api.saveSnapshot());
  if (res) notify("success", `快照已保存（${res.routes} 条路由 / ${res.rules} 条规则）`);
}

export async function restoreSnapshotNow(): Promise<void> {
  const res = await withBusy("正在恢复快照…", async () => {
    const result = await api.restoreSnapshot();
    await loadCore();
    return result;
  });
  if (res) notify("success", `快照已恢复：补回 ${res.addedRoutes} 条路由，${res.rules} 条规则`);
}

export async function setAdapterMetricAction(
  interfaceIndex: number,
  metric: number | null,
  family: "IPv4" | "IPv6" | "Both",
): Promise<boolean> {
  const ok = await withBusy("正在设置接口跃点数…", async () => {
    await api.setAdapterMetric(interfaceIndex, metric, family);
    await loadCore();
    return true;
  });
  if (ok) {
    notify("success", metric === null ? "已恢复自动跃点数" : `接口跃点数已设为 ${metric}（${family}）`);
  }
  return ok === true;
}

export async function lockRouteAction(route: RouteEntry): Promise<boolean> {
  const ok = await withBusy("正在锁定路由…", async () => {
    await api.lockRoute(route);
    await refreshLockState();
    await loadCore();
    return true;
  });
  if (ok) {
    notify("success", `已锁定 ${route.destination}${api.isWindows ? "，后台守护已启动" : ""}`);
    syncLockWatcher();
  }
  return ok === true;
}

export async function unlockRouteAction(route: RouteEntry): Promise<boolean> {
  const ok = await withBusy("正在解锁路由…", async () => {
    await api.unlockRoute(route);
    await refreshLockState();
    await loadCore();
    return true;
  });
  if (ok) notify("success", `已解锁 ${route.destination}`);
  return ok === true;
}

export async function reconcileNow(): Promise<void> {
  const result = await withBusy("正在重新锁定路由…", async () => {
    const res = await api.reconcileLocks();
    await refreshLockState();
    await loadCore();
    return res;
  });
  if (result) {
    if (!result.ok) {
      notify("error", result.message);
      void systemNotify("NetRoute 路由锁定失败", result.errors.map((e) => `${e.destination}: ${e.message}`).join("\n"), "lock-reconcile-error");
    } else {
      notify("success", result.relocked.length > 0 ? `已重新锁定 ${result.relocked.length} 条路由` : "全部锁定路由正常");
    }
  }
}

export async function checkUpdates(quiet = false): Promise<void> {
  try {
    await promptForUpdate({ quiet });
  } catch (error) {
    if (!quiet) notify("error", `检查更新失败：${messageOf(error)}`);
  }
}

export async function initNotifications(): Promise<void> {
  try {
    await Notifications.requestPermission();
  } catch {
    // unavailable on web / headless
  }
}
