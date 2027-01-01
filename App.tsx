import { cleanup, effect, mount, signal, View } from "nsh";
import { Application, Menu, Tray, Window } from "nsh/desktop";
import { Sidebar } from "./src/components/Sidebar";
import { TopBar } from "./src/components/TopBar";
import { ToastHost } from "./src/components/ToastHost";
import { ElevationDialog } from "./src/components/ElevationDialog";
import { Dashboard } from "./src/pages/Dashboard";
import { Adapters } from "./src/pages/Adapters";
import { Routes } from "./src/pages/Routes";
import { Rules } from "./src/pages/Rules";
import { Diagnose } from "./src/pages/Diagnose";
import { icons } from "./src/ui/icons";
import {
  allLocked,
  bootstrap,
  checkUpdates,
  currentLockStatus,
  currentPage,
  initNotifications,
  isDemo,
  isLockWatcherActive,
  go,
  reconcileNow,
  refreshAll,
} from "./src/store";

function showMainWindow() {
  Window.get("main")?.focus();
}

function hideMainWindow() {
  Window.get("main")?.hide();
}

function App() {
  void bootstrap();
  void initNotifications();
  // Startup update check: quiet in dev/web, prompts only when a newer release exists.
  if (!isDemo()) void checkUpdates(true);

  const launchAtLogin = signal(false);
  const readLogin = () => {
    Application.launchAtLogin()
      .then((enabled) => launchAtLogin.set(enabled))
      .catch(() => {});
  };
  readLogin();

  const toggleLogin = () => {
    Application.setLaunchAtLogin(!launchAtLogin())
      .catch(() => {})
      .then(readLogin);
  };

  effect(() => {
    const count = allLocked().length;
    const status = currentLockStatus();
    const watcher = isLockWatcherActive();
    const failed = status !== null && !status.ok;
    const tooltip = failed
      ? `NetRoute · 路由锁定失败（${count} 条锁定）`
      : count > 0
        ? `NetRoute · 路由锁定中（${count} 条${watcher ? " · 守护运行" : ""}）`
        : "NetRoute · 路由管理";
    Tray.set({
      icon: icons.route,
      tooltip,
      onClick: showMainWindow,
      menu: [
        { label: "显示主窗口", onSelect: showMainWindow },
        { label: "隐藏到托盘", onSelect: hideMainWindow },
        { type: "separator" },
        {
          label: failed
            ? `⚠ 锁定失败（${count} 条）`
            : count > 0
              ? `路由锁定中（${count} 条）`
              : "路由未锁定",
          disabled: true,
        },
        { label: "立即重新锁定", disabled: count === 0, onSelect: () => void reconcileNow() },
        { type: "separator" },
        { label: "开机自启", checked: launchAtLogin(), onSelect: toggleLogin },
        { label: "检查更新…", onSelect: () => void checkUpdates() },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  });
  cleanup(() => Tray.set(null));

  // Application menu: the shortcuts work even when the title bar (and with it the
  // menu bar) is hidden on Windows, so the whole app is reachable from the keyboard.
  effect(() => {
    Menu.setApplicationMenu([
      {
        label: "视图",
        submenu: [
          { label: "仪表盘", shortcut: "mod+1", onSelect: () => go("dashboard") },
          { label: "网卡", shortcut: "mod+2", onSelect: () => go("adapters") },
          { label: "路由表", shortcut: "mod+3", onSelect: () => go("routes") },
          { label: "绑定规则", shortcut: "mod+4", onSelect: () => go("rules") },
          { label: "诊断", shortcut: "mod+5", onSelect: () => go("diagnose") },
          { type: "separator" },
          { label: "刷新", shortcut: "mod+r", onSelect: () => void refreshAll() },
        ],
      },
      {
        label: "窗口",
        submenu: [
          { label: "显示主窗口", onSelect: showMainWindow },
          { label: "隐藏到托盘", onSelect: hideMainWindow },
          { type: "separator" },
          { role: "quit" },
        ],
      },
    ]);
  });
  cleanup(() => Menu.setApplicationMenu(null));

  return (
    <View class="flex-1 flex-row bg-background">
      <Sidebar />
      <View class="flex-1 overflow-hidden">
        <TopBar />
        <View class="flex-1 overflow-hidden px-4 pb-3">
          {currentPage() === "dashboard" ? (
            <Dashboard />
          ) : currentPage() === "adapters" ? (
            <Adapters />
          ) : currentPage() === "routes" ? (
            <Routes />
          ) : currentPage() === "rules" ? (
            <Rules />
          ) : (
            <Diagnose />
          )}
        </View>
      </View>
      <ToastHost />
      <ElevationDialog />
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    closeOnPress={false}
    onClosePress={() => {
      hideMainWindow();
    }}
  >
    <App />
  </Window>
));
