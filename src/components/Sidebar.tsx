import { appInfo, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { Segmented } from "../ui/Segmented";
import { Badge } from "../ui/Badge";
import { runtimeLabel } from "../api";
import {
  allAdapters,
  allLocked,
  allRoutes,
  allRules,
  checkUpdates,
  colorScheme,
  currentLockStatus,
  currentPage,
  go,
  isDemo,
  isLockWatcherActive,
  setScheme,
  type PageId,
} from "../store";

interface NavItem {
  id: PageId;
  label: string;
  icon: IconName;
  count?: () => number;
}

const ITEMS: NavItem[] = [
  { id: "dashboard", label: "仪表盘", icon: "dashboard" },
  { id: "adapters", label: "网卡", icon: "network", count: () => allAdapters().length },
  { id: "routes", label: "路由表", icon: "route", count: () => allRoutes().length },
  {
    id: "rules",
    label: "绑定规则",
    icon: "shield",
    count: () => allRules().filter((r) => r.enabled).length,
  },
  { id: "diagnose", label: "诊断", icon: "activity" },
];

function NavRow(props: NavItem) {
  const selected = () => currentPage() === props.id;
  return (
    <BaseButton
      testID={`nav-${props.id}`}
      accessibilityLabel={props.label}
      onPress={() => go(props.id)}
      class={`h-8 w-full flex-row items-center justify-between gap-2 rounded-(--radius-control) px-2.5 transition-colors duration-150 active:opacity-80 focus-visible:ring-2 focus-visible:ring-ring ${selected() ? "bg-selected" : "hover:bg-hover"}`}
    >
      <View class="flex-row items-center gap-2">
        <Icon
          name={props.icon}
          size="md"
          tint={selected() ? "tint-primary" : "tint-muted-foreground"}
        />
        <Text
          class={`text-[13px] font-medium ${selected() ? "text-primary" : "text-sidebar-foreground"}`}
        >
          {props.label}
        </Text>
      </View>
      <If when={!!props.count}>
        <Text class="text-xs tabular-nums text-muted-foreground">{props.count ? props.count() : 0}</Text>
      </If>
    </BaseButton>
  );
}

export function Sidebar() {
  return (
    <View class="w-48 border-r border-sidebar-border bg-sidebar">
      <View class="h-8" desktop={{ windowDrag: true }} />
      <View class="gap-3 px-2.5 pb-3">
        <View class="flex-row items-center gap-3 px-2 pt-1">
          <View class="size-7 items-center justify-center rounded-(--radius-control) bg-primary">
            <Icon name="route" size="lg" tint="tint-primary-foreground" />
          </View>
          <View class="gap-0.5">
            <Text class="text-sm font-semibold text-foreground">NetRoute</Text>
            <Text class="text-xs text-muted-foreground">多网卡 · 多路由 · 绑定</Text>
          </View>
        </View>

        <View class="gap-1">
          <Text class="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            导航
          </Text>
          <Each of={ITEMS} key={(item) => item.id}>
            {(item) => <NavRow id={item().id} label={item().label} icon={item().icon} count={item().count} />}
          </Each>
        </View>

        <View class="gap-2 rounded-(--radius-card) border border-sidebar-border bg-card p-2.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-semibold text-muted-foreground">运行模式</Text>
            <Badge label={isDemo() ? "演示" : "原生"} tone={isDemo() ? "info" : "success"} />
          </View>
          <Text class="text-xs leading-relaxed text-muted-foreground">{runtimeLabel()}</Text>
          <View class="h-px bg-border" />
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-semibold text-muted-foreground">路由锁定</Text>
            <If
              when={currentLockStatus() !== null && !currentLockStatus()!.ok}
              else={
                <If
                  when={allLocked().length > 0}
                  else={<Badge label="未锁定" tone="neutral" />}
                >
                  <Badge label={`锁定中 ${allLocked().length}`} tone="success" />
                </If>
              }
            >
              <Badge label="锁定失败" tone="danger" />
            </If>
          </View>
          <Text class="text-xs leading-relaxed text-muted-foreground">
            {allLocked().length === 0
              ? "在路由表点锁形按钮，网络变化后自动重锁。"
              : isLockWatcherActive()
                ? `后台守护运行中 · ${currentLockStatus()?.message ?? "监控路由变化"}`
                : isDemo()
                  ? "演示模式：不启动后台 PowerShell 守护。"
                  : "守护未运行，点击路由页锁定按钮或重新锁定。"}
          </Text>
        </View>

        <View class="flex-row items-center justify-between gap-2 px-1">
          <Text class="text-xs text-muted-foreground">NetRoute v{appInfo().version ?? "1.0.0"}</Text>
          <Button label="检查更新" variant="ghost" size="sm" onPress={() => void checkUpdates()} />
        </View>

        <View class="gap-2">
          <Text class="px-1 text-xs font-semibold text-muted-foreground">外观</Text>
          <Segmented
            label="外观"
            value={colorScheme()}
            onChange={(value) => setScheme(value as "system" | "light" | "dark")}
            options={[
              { value: "system", label: "自动" },
              { value: "light", label: "浅色" },
              { value: "dark", label: "深色" },
            ]}
            stretch={true}
          />
        </View>
      </View>
    </View>
  );
}
