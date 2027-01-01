import { batch, Notifications, setColorScheme, signal } from "nsh";
import { promptForUpdate } from "nsh/updater";
import * as api from "./api";
import type { CoreOp } from "./api";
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
  RouteHistoryEntry,
  RouteInput,
  RuleConflict,
  RuleInput,
  RuleTestResult,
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
const routeHistory = signal<RouteHistoryEntry[]>([]);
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
const elevationRequest = signal<CoreOp | null>(null);
const ruleTest = signal<RuleTestResult | null>(null);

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
export const allRouteHistory = () => routeHistory();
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
export const currentElevation = () => elevationRequest();
export const ruleTestResult = () => ruleTest();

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

/** The watcher is wanted while any route is locked OR any enabled domain rule exists (it refreshes those too). */
function needsLockWatcher(): boolean {
  return lockedRoutes().length > 0 || allRules().some((rule) => rule.enabled && rule.matchType === "domain");
}

function handleLockExit(result: { code?: number | null; signal?: string | null; error?: string | null }): void {
  watchHandle = null;
  lockWatcherActive.set(false);
  if (!watchWanted || !needsLockWatcher()) return;
  const reason = result.error ?? `退出码 ${result.code ?? "未知"}`;
  notify("error", `路由锁定守护中断（${reason}），5 秒后重试`);
  void systemNotify("NetRoute 锁定守护中断", `后台守护进程已退出（${reason}），正在尝试重启。`, "lock-watcher-exit");
  if (watchRestartTimer) clearTimeout(watchRestartTimer);
  watchRestartTimer = setTimeout(() => {
    watchRestartTimer = null;
    if (watchWanted && needsLockWatcher()) syncLockWatcher();
  }, 5000);
}

function syncLockWatcher(): void {
  if (!api.isWindows) return;
  if (!needsLockWatcher()) {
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
  // One `snapshot` core call (one PowerShell process) replaces the previous 7-call reload.
  const snap = await api.snapshot();
  batch(() => {
    adapters.set(snap.adapters);
    routes.set(snap.routes);
    routeHistory.set(snap.routeHistory);
    rules.set(snap.rules);
    report.set(snap.report);
    lockedRoutes.set(snap.locked);
    lockStatus.set(snap.lockStatus);
    audit.set(snap.audit);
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

/** App startup: load everything from the core (no pending-action replay any more). */
export async function bootstrap(): Promise<void> {
  await refreshAll();
}

export function cancelElevation(): void {
  elevationRequest.set(null);
}

/**
 * Runs the one operation the user asked to elevate. The elevated child writes its JSON
 * result to a file, which is applied here exactly like a normal (non-elevated) result.
 */
export async function confirmElevation(): Promise<void> {
  const op = elevationRequest();
  if (!op) return;
  elevationRequest.set(null);
  const result = await withBusy("等待管理员授权…", async () => api.runCoreElevated(op.args));
  if (!result) return;
  await applyElevatedResult(op, result);
}

function ruleUpdatedToast(name: string): string {
  return `已更新规则 ${name}（已清除其托管路由，请重新点「应用规则」）`;
}

async function applyElevatedResult(op: CoreOp, result: any): Promise<void> {
  try {
    switch (op.key) {
      case "route.add":
        await loadCore();
        notify("success", `已添加路由 ${result.route?.destination ?? ""}`);
        break;
      case "route.update":
        await loadCore();
        notify("success", `已更新路由 ${result.route?.destination ?? ""}`);
        break;
      case "route.delete":
        await loadCore();
        notify("success", `已删除路由 ${result.destination ?? ""}`);
        break;
      case "route.disable":
        await loadCore();
        notify("success", `已停用路由 ${result.destination ?? ""}（已保留在路由历史）`);
        break;
      case "route.enable":
        await loadCore();
        notify("success", `已启用路由 ${result.route?.destination ?? ""}`);
        break;
      case "route.forget":
        await loadCore();
        notify("success", "已移除路由历史记录");
        break;
      case "adapter.metric":
        await loadCore();
        notify(
          "success",
          result.updated?.automatic
            ? "已恢复自动跃点数"
            : `接口跃点数已设为 ${result.updated?.metric}（${result.updated?.family ?? (result.updated?.families ?? []).join("/")}）`,
        );
        break;
      case "adapter.dns":
        await loadCore();
        notify("success", `已更新 #${result.updated?.interfaceIndex} 的 DNS 与后缀`);
        break;
      case "rules.apply": {
        lastApplyDiff.set(result.diff ?? []);
        await loadCore();
        if (result.success === false) notify("error", `应用失败，已整体回滚（${(result.errors ?? []).length} 条错误）`);
        else notify("success", `已应用 ${(result.applied ?? []).length} 条路由绑定`);
        break;
      }
      case "rules.refresh": {
        await loadCore();
        const changed = (result.changed ?? []).length;
        const failed = (result.errors ?? []).length;
        if (failed > 0) notify("error", `域名刷新完成，但有 ${failed} 条失败`);
        else if (changed === 0) notify("info", "域名解析未变化");
        else notify("success", `已刷新 ${changed} 条域名规则`);
        break;
      }
      case "rules.clear":
        await loadCore();
        notify("success", `已清除 ${result.removedRoutes ?? 0} 条由规则创建的路由`);
        break;
      case "rules.update":
        await loadCore();
        notify("success", ruleUpdatedToast(result.rule?.name ?? ""));
        break;
      case "rules.delete":
        await loadCore();
        if (result.missing) notify("info", "规则已不存在");
        else notify("success", "已删除规则及其托管路由");
        break;
      case "lock.add":
        await refreshLockState();
        await loadCore();
        notify("success", `已锁定 ${result.entry?.destination ?? ""}${api.isWindows ? "，后台守护已启动" : ""}`);
        syncLockWatcher();
        break;
      case "lock.remove":
        await refreshLockState();
        await loadCore();
        notify("success", `已解锁 ${result.destination ?? ""}`);
        break;
      case "lock.reconcile": {
        await refreshLockState();
        await loadCore();
        const res = result.result ?? {};
        notify(res.ok === false ? "error" : "success", String(res.message ?? "全部锁定路由正常"));
        break;
      }
      case "snapshot.restore":
        await loadCore();
        notify("success", `快照已恢复：补回 ${result.addedRoutes ?? 0} 条路由，${result.rules ?? 0} 条规则`);
        break;
      default:
        await loadCore();
        notify("success", op.label);
    }
  } catch (error) {
    notify("error", messageOf(error));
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

/** Like withBusy, but an ADMIN_REQUIRED error opens the elevation dialog instead of a toast. */
async function withElevatable<T>(label: string, op: CoreOp, action: () => Promise<T>): Promise<T | null> {
  if (busy()) return null;
  busy.set(label);
  try {
    return await action();
  } catch (error) {
    if (api.isAdminRequiredError(error)) {
      elevationRequest.set(op);
      return null;
    }
    notify("error", messageOf(error));
    return null;
  } finally {
    busy.set(null);
  }
}

export async function createRoute(input: RouteInput): Promise<boolean> {
  const ok = await withElevatable(
    "正在添加路由…",
    { key: "route.add", label: `添加路由 ${input.destination}`, args: api.routeAddArgs(input) },
    async () => {
      await api.addRoute(input);
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", `已添加路由 ${input.destination}`);
  return ok === true;
}

export async function editRoute(oldRoute: RouteEntry, input: RouteInput): Promise<boolean> {
  const ok = await withElevatable(
    "正在更新路由…",
    { key: "route.update", label: `更新路由 ${input.destination}`, args: api.routeUpdateArgs(oldRoute, input) },
    async () => {
      await api.updateRoute(oldRoute, input);
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", `已更新路由 ${input.destination}`);
  return ok === true;
}

export async function removeRoute(route: RouteEntry, force = false): Promise<boolean> {
  const ok = await withElevatable(
    "正在删除路由…",
    { key: "route.delete", label: `删除路由 ${route.destination}`, args: api.routeDeleteArgs(route, force) },
    async () => {
      await api.deleteRoute(route, force);
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", `已删除路由 ${route.destination}`);
  return ok === true;
}

/** Removes the route from the live table but keeps it in 路由历史 so it can be re-enabled. */
export async function disableRouteAction(route: RouteEntry, force = false): Promise<boolean> {
  const ok = await withElevatable(
    "正在停用路由…",
    { key: "route.disable", label: `停用路由 ${route.destination}`, args: api.routeDisableArgs(route, force) },
    async () => {
      await api.disableRoute(route, force);
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", `已停用路由 ${route.destination}（已保留在路由历史）`);
  return ok === true;
}

/** Re-adds a route stored in 路由历史. */
export async function enableRouteAction(entry: RouteHistoryEntry): Promise<boolean> {
  const ok = await withElevatable(
    "正在启用路由…",
    { key: "route.enable", label: `启用路由 ${entry.destination}`, args: api.routeEnableArgs(entry) },
    async () => {
      await api.enableRoute(entry);
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", `已启用路由 ${entry.destination}`);
  return ok === true;
}

/** Forgets a 路由历史 record; while the entry is enabled its live route is deleted too. */
export async function forgetRouteAction(entry: RouteHistoryEntry): Promise<boolean> {
  const ok = await withElevatable(
    "正在移除历史记录…",
    { key: "route.forget", label: `移除历史路由 ${entry.destination}`, args: api.routeForgetArgs(entry) },
    async () => {
      await api.forgetRouteHistory(entry);
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", `已移除历史路由 ${entry.destination}`);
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

export async function updateRuleAction(id: string, input: RuleInput): Promise<boolean> {
  const ok = await withElevatable(
    "正在更新规则…",
    { key: "rules.update", label: `更新规则 ${input.match}`, args: api.rulesUpdateArgs(id, input) },
    async () => {
      await api.updateRule(id, input);
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", ruleUpdatedToast(input.name.trim() || input.match.trim()));
  return ok === true;
}

export async function removeRule(id: string): Promise<boolean> {
  // Always reload, even when the core reported an error: otherwise a rule that is already
  // gone (deleted elsewhere, or clobbered by another writer) stays on screen.
  const removed = await withElevatable(
    "正在删除规则…",
    { key: "rules.delete", label: "删除绑定规则", args: api.rulesDeleteArgs(id) },
    async () => {
      try {
        return await api.deleteRule(id);
      } finally {
        await loadCore();
      }
    },
  );
  if (removed === null) return false;
  if (rules().some((rule) => rule.id === id)) {
    notify("error", "删除规则失败：规则仍然存在，请重试");
    return false;
  }
  notify("success", "已删除规则及其托管路由");
  return true;
}

export async function toggleRuleById(id: string): Promise<void> {
  await withBusy("正在切换规则…", async () => {
    await api.toggleRule(id);
    await loadCore();
    return true;
  });
}

export async function applyAllRules(): Promise<ApplyResult | null> {
  const result = await withElevatable(
    "正在应用规则…",
    { key: "rules.apply", label: "应用绑定规则", args: api.rulesApplyArgs() },
    async () => {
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
  const result = await withElevatable(
    "正在刷新域名解析…",
    { key: "rules.refresh", label: "刷新域名规则", args: api.rulesRefreshArgs() },
    async () => {
      const res = await api.refreshDomainRules();
      await loadCore();
      return res;
    },
  );
  if (result) {
    if (result.errors.length > 0) notify("error", `域名刷新完成，但有 ${result.errors.length} 条失败`);
    else if (result.changed.length === 0) notify("info", "域名解析未变化");
    else notify("success", `已刷新 ${result.changed.length} 条域名规则`);
  }
}

export async function setAdapterDnsAction(interfaceIndex: number, dns: string[], suffix: string): Promise<boolean> {
  const ok = await withElevatable(
    "正在设置 DNS…",
    { key: "adapter.dns", label: `设置 #${interfaceIndex} 的 DNS 与后缀`, args: api.adapterDnsArgs(interfaceIndex, dns, suffix) },
    async () => {
      await api.setAdapterDns(interfaceIndex, dns, suffix);
      await loadCore();
      return true;
    },
  );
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

/** Read-only rule test: resolves the target and shows which rule/route would win. */
export async function runRuleTest(target: string): Promise<void> {
  const value = target.trim();
  if (!value) return;
  const res = await withBusy("正在测试规则…", async () => api.testRuleTarget(value));
  if (res) ruleTest.set(res);
}

export async function clearRules(): Promise<void> {
  const removed = await withElevatable(
    "正在清除托管路由…",
    { key: "rules.clear", label: "清除规则托管路由", args: api.rulesClearArgs() },
    async () => {
      const count = await api.clearAppliedRules();
      await loadCore();
      return count;
    },
  );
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
  const res = await withElevatable(
    "正在恢复快照…",
    { key: "snapshot.restore", label: "恢复最新快照", args: api.snapshotRestoreArgs() },
    async () => {
      const result = await api.restoreSnapshot();
      await loadCore();
      return result;
    },
  );
  if (res) notify("success", `快照已恢复：补回 ${res.addedRoutes} 条路由，${res.rules} 条规则`);
}

export async function setAdapterMetricAction(
  interfaceIndex: number,
  metric: number | null,
  family: "IPv4" | "IPv6" | "Both",
): Promise<boolean> {
  const ok = await withElevatable(
    "正在设置接口跃点数…",
    { key: "adapter.metric", label: `设置 #${interfaceIndex} 的接口跃点数`, args: api.adapterMetricArgs(interfaceIndex, metric, family) },
    async () => {
      await api.setAdapterMetric(interfaceIndex, metric, family);
      await loadCore();
      return true;
    },
  );
  if (ok) {
    notify("success", metric === null ? "已恢复自动跃点数" : `接口跃点数已设为 ${metric}（${family}）`);
  }
  return ok === true;
}

export async function lockRouteAction(route: RouteEntry): Promise<boolean> {
  const ok = await withElevatable(
    "正在锁定路由…",
    { key: "lock.add", label: `锁定路由 ${route.destination}`, args: api.lockAddArgs(route) },
    async () => {
      await api.lockRoute(route);
      await refreshLockState();
      await loadCore();
      return true;
    },
  );
  if (ok) {
    notify("success", `已锁定 ${route.destination}${api.isWindows ? "，后台守护已启动" : ""}`);
    syncLockWatcher();
  }
  return ok === true;
}

export async function unlockRouteAction(route: RouteEntry): Promise<boolean> {
  const ok = await withElevatable(
    "正在解锁路由…",
    { key: "lock.remove", label: `解锁路由 ${route.destination}`, args: api.lockRemoveArgs(route) },
    async () => {
      await api.unlockRoute(route);
      await refreshLockState();
      await loadCore();
      return true;
    },
  );
  if (ok) notify("success", `已解锁 ${route.destination}`);
  return ok === true;
}

export async function reconcileNow(): Promise<void> {
  const result = await withElevatable(
    "正在重新锁定路由…",
    { key: "lock.reconcile", label: "立即重新锁定路由", args: api.lockReconcileArgs() },
    async () => {
      const res = await api.reconcileLocks();
      await refreshLockState();
      await loadCore();
      return res;
    },
  );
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
