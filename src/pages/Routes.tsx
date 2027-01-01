import { computed, List, Scroll, signal, Text, View } from "nsh";
import { AlertDialog } from "nsh/base";
import { Button, IconButton } from "../ui/Button";
import { Card, SectionTitle } from "../ui/Card";
import { Badge } from "../ui/Badge";
import { Field } from "../ui/Field";
import { Select } from "../ui/Select";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { SearchInput } from "../ui/SearchInput";
import { Dialog } from "../ui/Dialog";
import { Empty, Spinner } from "../ui/Empty";
import { PageHeader } from "../components/TopBar";
import {
  allAdapters,
  allRouteHistory,
  allRoutes,
  busyLabel,
  createRoute,
  disableRouteAction,
  editRoute,
  enableRouteAction,
  forgetRouteAction,
  isLoading,
  lockRouteAction,
  removeRoute,
  unlockRouteAction,
} from "../store";
import { parseDestination } from "../netmask";
import type { Family, RouteEntry, RouteHistoryEntry } from "../types";

function validRouteDestination(value: string, family: Family): string | null {
  const parsed = parseDestination(value);
  if (!parsed.ok) return parsed.error ?? "目标网段格式不正确";
  if (parsed.family !== family) return `当前选择 ${family}，但输入的是 ${parsed.family} 网段`;
  return null;
}

type RouteSortKey = "default" | "destination" | "interface" | "metric" | "nextHop";

const ROUTE_SORT_OPTIONS: { value: RouteSortKey; title: string }[] = [
  { value: "default", title: "默认" },
  { value: "destination", title: "目标网段" },
  { value: "interface", title: "网卡" },
  { value: "metric", title: "metric" },
  { value: "nextHop", title: "下一跳" },
];

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRoutes(a: RouteEntry, b: RouteEntry, key: RouteSortKey): number {
  switch (key) {
    case "destination":
      return compareText(a.destination, b.destination) || compareText(a.family, b.family);
    case "interface":
      return (
        compareText(a.interfaceAlias, b.interfaceAlias) ||
        a.interfaceIndex - b.interfaceIndex ||
        compareText(a.destination, b.destination)
      );
    case "metric":
      return a.metric - b.metric || compareText(a.destination, b.destination);
    case "nextHop":
      return compareText(a.nextHop, b.nextHop) || compareText(a.destination, b.destination);
    default:
      return 0;
  }
}

/** The history entry's live route, or a RouteEntry-shaped stand-in built from the stored record. */
function historyEntryRoute(entry: RouteHistoryEntry): RouteEntry {
  const id = `${entry.destination}|${entry.interfaceIndex}|${entry.nextHop}`;
  return (
    allRoutes().find((route) => route.id === id) ?? {
      id,
      family: entry.family,
      destination: entry.destination,
      nextHop: entry.nextHop,
      interfaceIndex: entry.interfaceIndex,
      interfaceAlias: entry.interfaceAlias,
      interfaceGuid: entry.interfaceGuid,
      metric: entry.metric,
      protocol: "NetMgmt",
      persistent: entry.persistent,
      managed: true,
      locked: false,
    }
  );
}

export function Routes() {
  const familyFilter = signal<"all" | Family>("all");
  const query = signal("");
  const sortKey = signal<RouteSortKey>("default");
  const sortDesc = signal(false);
  const formOpen = signal(false);
  const editing = signal<RouteEntry | null>(null);
  const family = signal<Family>("IPv4");
  const destination = signal("");
  const nextHop = signal("");
  const interfaceIndex = signal<string | null>(null);
  const metric = signal("25");
  const persistent = signal(false);
  const formError = signal<string | null>(null);

  const filteredRoutes = computed(() => {
    const familyValue = familyFilter();
    const q = query().trim().toLowerCase();
    const list = allRoutes().filter((route) => {
      if (familyValue !== "all" && route.family !== familyValue) return false;
      if (!q) return true;
      return (
        route.destination.toLowerCase().includes(q) ||
        route.nextHop.toLowerCase().includes(q) ||
        route.interfaceAlias.toLowerCase().includes(q)
      );
    });
    const key = sortKey();
    if (key === "default") return list;
    const sorted = [...list].sort((a, b) => compareRoutes(a, b, key));
    return sortDesc() ? sorted.reverse() : sorted;
  });

  const interfaceOptions = () =>
    allAdapters().map((adapter) => ({
      value: String(adapter.id),
      title: `${adapter.name}  #${adapter.id}  ${adapter.ipv4[0] ?? adapter.ipv6[0] ?? "无地址"}`,
    }));

  function openCreate() {
    editing.set(null);
    family.set("IPv4");
    destination.set("");
    nextHop.set("");
    const firstUp = allAdapters().find((a) => a.status === "Up") ?? allAdapters()[0];
    interfaceIndex.set(firstUp ? String(firstUp.id) : null);
    metric.set("25");
    persistent.set(false);
    formError.set(null);
    formOpen.set(true);
  }

  function openEdit(route: RouteEntry) {
    editing.set(route);
    family.set(route.family);
    destination.set(route.destination);
    nextHop.set(route.nextHop === "0.0.0.0" || route.nextHop === "::" ? "" : route.nextHop);
    interfaceIndex.set(String(route.interfaceIndex));
    metric.set(String(route.metric));
    persistent.set(route.persistent);
    formError.set(null);
    formOpen.set(true);
  }

  async function submit() {
    const destError = validRouteDestination(destination(), family());
    if (destError) {
      formError.set(destError);
      return;
    }
    if (!interfaceIndex()) {
      formError.set("请选择出站网卡");
      return;
    }
    const metricNumber = Number(metric());
    if (!Number.isInteger(metricNumber) || metricNumber < 0 || metricNumber > 65535) {
      formError.set("metric 应为 0–65535 的整数");
      return;
    }
    formError.set(null);
    const parsed = parseDestination(destination());
    const isDefault = parsed.cidr === "0.0.0.0/0" || parsed.cidr === "::/0";
    const current = editing();
    if (isDefault && !current) {
      const answer = await AlertDialog.show({
        title: "新增默认路由？",
        description: `${parsed.cidr} 会参与默认出口竞争（按接口 metric + 路由 metric 选优），可能改变整机上网出口。确认继续？`,
        actions: [
          { id: "cancel", label: "取消", role: "cancel" },
          { id: "add", label: "仍然新增", role: "default" },
        ],
      });
      if (answer.action !== "add") return;
    }
    const input = {
      family: family(),
      destination: parsed.cidr,
      nextHop: nextHop().trim(),
      interfaceIndex: Number(interfaceIndex()),
      metric: metricNumber,
      persistent: persistent(),
    };
    const ok = current ? await editRoute(current, input) : await createRoute(input);
    if (ok) formOpen.set(false);
  }

  const isDefaultDestination = () => {
    const parsed = parseDestination(destination());
    return parsed.ok && (parsed.cidr === "0.0.0.0/0" || parsed.cidr === "::/0");
  };

  async function confirmDelete(route: RouteEntry) {
    const isDefault = route.destination === "0.0.0.0/0" || route.destination === "::/0";
    const result = await AlertDialog.show({
      title: isDefault ? "删除默认路由？" : "删除这条路由？",
      description: isDefault
        ? `删除默认路由 ${route.destination} 可能导致整机断网。确认继续？`
        : `将从接口 ${route.interfaceAlias} (#${route.interfaceIndex}) 删除 ${route.destination} → ${route.nextHop}。`,
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "delete", label: "删除", role: "destructive" },
      ],
    });
    if (result.action !== "delete") return;
    await removeRoute(route, isDefault);
  }

  async function confirmDisable(route: RouteEntry) {
    const isDefault = route.destination === "0.0.0.0/0" || route.destination === "::/0";
    const result = await AlertDialog.show({
      title: isDefault ? "停用默认路由？" : "停用这条路由？",
      description: isDefault
        ? `停用默认路由 ${route.destination} 可能导致整机断网。它将从路由表移除，但保留在路由历史，可随时重新启用。确认继续？`
        : `将从接口 ${route.interfaceAlias} (#${route.interfaceIndex}) 停用 ${route.destination} → ${route.nextHop}，记录保留在路由历史，可随时重新启用。`,
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "disable", label: "停用", role: "destructive" },
      ],
    });
    if (result.action !== "disable") return;
    await disableRouteAction(route, isDefault);
  }

  async function toggleHistory(entry: RouteHistoryEntry) {
    if (entry.enabled) {
      await confirmDisable(historyEntryRoute(entry));
      return;
    }
    await enableRouteAction(entry);
  }

  async function confirmForget(entry: RouteHistoryEntry) {
    const result = await AlertDialog.show({
      title: "移除这条历史记录？",
      description: entry.enabled
        ? `将删除路由 ${entry.destination} → ${entry.nextHop}，并移除它的历史记录。`
        : `将移除 ${entry.destination} → ${entry.nextHop} 的历史记录（该路由当前已停用）。`,
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "forget", label: "移除", role: "destructive" },
      ],
    });
    if (result.action !== "forget") return;
    await forgetRouteAction(entry);
  }

  return (
    <View class="flex-1 gap-0">
      <PageHeader
        title="路由表"
        subtitle="IPv4 / IPv6 路由增删改查，支持持久化与托管路由"
        actionLabel="新增路由"
        actionIcon="plus"
        onAction={openCreate}
      />

      <View class="flex-row flex-wrap items-center gap-2 pb-3">
        <View class="shrink-0">
          <Segmented
            label="地址族筛选"
            value={familyFilter()}
            onChange={(value) => familyFilter.set(value as "all" | Family)}
            options={[
              { value: "all", label: "全部" },
              { value: "IPv4", label: "IPv4" },
              { value: "IPv6", label: "IPv6" },
            ]}
          />
        </View>
        <SearchInput
          value={query()}
          onChange={(value) => query.set(value)}
          placeholder="搜索目标、下一跳或网卡"
          label="搜索路由"
          class="min-w-48 flex-1"
          testID="route-search"
        />
        <View class="w-36 shrink-0">
          <Select
            label="排序方式"
            value={sortKey()}
            items={ROUTE_SORT_OPTIONS}
            onChange={(value) => sortKey.set(value as RouteSortKey)}
            testID="route-sort"
          />
        </View>
        <Button
          label={sortDesc() ? "降序" : "升序"}
          icon={sortDesc() ? "chevronDown" : "chevronUp"}
          variant="outline"
          size="sm"
          disabled={sortKey() === "default"}
          onPress={() => sortDesc.set(!sortDesc())}
          testID="route-sort-dir"
        />
        <Text class="shrink-0 text-xs text-muted-foreground">{filteredRoutes().length} 条</Text>
      </View>

      <If when={isLoading() && allRoutes().length === 0}>
        <Card class="items-center py-8">
          <Spinner label="正在读取路由表…" />
        </Card>
      </If>

      <If when={!(isLoading() && allRoutes().length === 0)}>
        <Card padded={false} class="flex-1 overflow-hidden">
          <If
            when={filteredRoutes().length === 0}
            else={
              <List
                each={filteredRoutes()}
                keyExtractor={(route) => route.id}
                estimatedItemSize={48}
                class="flex-1"
                contentClass="py-1"
              >
                {(route) => (
                  <View class="flex-row items-center gap-2 border-b border-border px-3 py-1.5 hover:bg-hover">
                    <Switch
                      checked={true}
                      disabled={route().locked}
                      onChange={() => void confirmDisable(route())}
                      label={
                        route().locked
                          ? `路由 ${route().destination} 已锁定，先解锁再停用`
                          : `停用路由 ${route().destination}`
                      }
                    />
                    <Badge label={route().family} tone={route().family === "IPv4" ? "primary" : "info"} />
                    <View class="flex-1 gap-1">
                      <View class="flex-row items-center gap-2">
                        <Text class="font-mono text-sm font-semibold text-foreground">
                          {route().destination}
                        </Text>
                        <Text class="text-xs text-muted-foreground">→</Text>
                        <Text class="font-mono text-sm text-foreground">
                          {route().nextHop}
                        </Text>
                        <If when={route().persistent}>
                          <Badge label="持久化" tone="success" />
                        </If>
                        <If when={route().managed}>
                          <Badge label="NetRoute" tone="primary" />
                        </If>
                        <If when={route().locked}>
                          <Badge label="已锁定" tone="warning" />
                        </If>
                      </View>
                      <Text class="text-xs text-muted-foreground">
                        {route().interfaceAlias} (#{route().interfaceIndex}) · metric {route().metric} · {route().protocol}
                      </Text>
                    </View>
                    <IconButton
                      icon={route().locked ? "unlock" : "lock"}
                      label={route().locked ? `解锁路由 ${route().destination}` : `锁定路由 ${route().destination}`}
                      variant={route().locked ? "secondary" : "ghost"}
                      onPress={() => void (route().locked ? unlockRouteAction(route()) : lockRouteAction(route()))}
                    />
                    <IconButton
                      icon="edit"
                      label={`编辑路由 ${route().destination}`}
                      disabled={route().locked}
                      onPress={() => openEdit(route())}
                    />
                    <IconButton
                      icon="trash"
                      label={route().locked ? `路由 ${route().destination} 已锁定，先解锁` : `删除路由 ${route().destination}`}
                      variant="danger"
                      disabled={route().locked}
                      onPress={() => void confirmDelete(route())}
                    />
                  </View>
                )}
              </List>
            }
          >
            <Empty icon="route" title="没有匹配的路由" description="调整筛选条件，或新增一条路由。">
              <Button label="新增路由" icon="plus" onPress={openCreate} />
            </Empty>
          </If>
        </Card>
      </If>

      <Card padded={false} class="mt-3 shrink-0 overflow-hidden">
        <View class="flex-row items-center justify-between gap-2 border-b border-border px-3 py-1.5">
          <SectionTitle
            title="路由历史（已添加的路由）"
            subtitle="通过 NetRoute 添加的路由会保留在这里，停用后随时可以重新启用"
          />
          <Text class="shrink-0 text-xs text-muted-foreground">{allRouteHistory().length} 条</Text>
        </View>
        <If
          when={allRouteHistory().length === 0}
          else={
            <Scroll class="max-h-56" contentClass="py-1">
              <Each of={allRouteHistory()} key={(entry) => entry.id}>
                {(entry) => (
                  <View class="flex-row items-center gap-2 border-b border-border px-3 py-1.5 hover:bg-hover">
                    <Switch
                      checked={entry().enabled}
                      onChange={() => void toggleHistory(entry())}
                      label={
                        entry().enabled
                          ? `停用历史路由 ${entry().destination}`
                          : `启用历史路由 ${entry().destination}`
                      }
                    />
                    <View class="flex-1 gap-1">
                      <View class="flex-row items-center gap-2">
                        <Text class="font-mono text-sm font-semibold text-foreground">{entry().destination}</Text>
                        <Text class="text-xs text-muted-foreground">→</Text>
                        <Text class="font-mono text-sm text-foreground">{entry().nextHop}</Text>
                        <Badge
                          label={entry().enabled ? "已启用" : "已停用"}
                          tone={entry().enabled ? "success" : "neutral"}
                        />
                        <If when={entry().persistent}>
                          <Badge label="持久化" tone="success" />
                        </If>
                      </View>
                      <Text class="text-xs text-muted-foreground">
                        {`${entry().interfaceAlias} (#${entry().interfaceIndex}) · metric ${entry().metric} · 创建于 ${entry().createdAt.slice(0, 19).replace("T", " ")}`}
                      </Text>
                    </View>
                    <IconButton
                      icon="trash"
                      label={`移除历史路由 ${entry().destination}`}
                      variant="danger"
                      onPress={() => void confirmForget(entry())}
                    />
                  </View>
                )}
              </Each>
            </Scroll>
          }
        >
          <View class="items-center gap-1 px-3 py-4">
            <Text class="text-sm font-semibold text-foreground">还没有路由历史</Text>
            <Text class="text-xs text-muted-foreground">
              通过「新增路由」添加的路由会记录在这里，停用后也可以随时重新启用。
            </Text>
          </View>
        </If>
      </Card>

      <Dialog
        open={formOpen()}
        onOpenChange={(open) => formOpen.set(open)}
        title={editing() ? "编辑路由" : "新增路由"}
        subtitle={editing() ? `修改 ${editing()!.destination} 的目标、出口或跃点数` : "创建一条新的 IPv4 / IPv6 路由"}
        testID="route-dialog"
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="取消" variant="ghost" onPress={() => formOpen.set(false)} />
            <Button
              label={editing() ? "保存修改" : "添加路由"}
              icon="check"
              disabled={!!busyLabel()}
              loading={!!busyLabel()}
              onPress={() => void submit()}
              testID="route-save"
            />
          </View>
        }
      >
        <View class="gap-2.5">
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">地址族</Text>
            <Segmented
              label="地址族"
              value={family()}
              onChange={(value) => family.set(value as Family)}
              options={[
                { value: "IPv4", label: "IPv4" },
                { value: "IPv6", label: "IPv6" },
              ]}
              stretch={true}
            />
          </View>
          <Field
            label="目标网段（CIDR）"
            value={destination()}
            onChange={(value) => destination.set(value)}
            placeholder={family() === "IPv4" ? "10.20.0.0/16 或 10.20.0.0 255.255.0.0" : "例如 fd00::/64"}
            help="支持前缀长度（/16）、点分掩码（/255.255.0.0）或空格写法（10.20.0.0 255.255.0.0）。"
            monospace={true}
            testID="route-destination"
          />
          <Field
            label="下一跳"
            value={nextHop()}
            onChange={(value) => nextHop.set(value)}
            placeholder={family() === "IPv4" ? "例如 10.0.0.1（留空 = 0.0.0.0）" : "例如 fe80::1（留空 = ::）"}
            help="留空表示 on-link 路由，直接使用所选网卡。"
            monospace={true}
            testID="route-nexthop"
          />
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">出站网卡</Text>
            <Select
              label="出站网卡"
              value={interfaceIndex()}
              items={interfaceOptions()}
              onChange={(value) => interfaceIndex.set(value)}
              placeholder="选择网卡"
              testID="route-interface"
            />
          </View>
          <Field
            label="路由跃点数（metric）"
            value={metric()}
            onChange={(value) => metric.set(value.replace(/[^0-9]/g, ""))}
            placeholder="25"
            help="总代价 = 路由 metric + 接口 metric；越小越优先。"
            monospace={true}
            testID="route-metric"
          />
          <View class="flex-row items-center justify-between rounded-(--radius-control) bg-secondary px-2.5 py-1.5">
            <View class="flex-1 gap-0.5">
              <Text class="text-sm font-medium text-foreground">持久化路由</Text>
              <Text class="text-xs text-muted-foreground">写入 PersistentStore，重启后仍然生效</Text>
            </View>
            <Switch checked={persistent()} onChange={(checked) => persistent.set(checked)} label="持久化路由" />
          </View>
          <If when={isDefaultDestination()}>
            <Text class="rounded-(--radius-control) bg-warning-soft px-2.5 py-1 text-xs leading-relaxed text-warning">
              {editing()
                ? "正在编辑默认路由，修改后可能立即影响整机联网。"
                : "这是默认路由（0.0.0.0/0 或 ::/0），保存前会再次确认；它可能改变整机默认出口。"}
            </Text>
          </If>
          <If when={!!formError()}>
            <Text class="rounded-(--radius-control) bg-destructive-soft px-2.5 py-1 text-xs text-destructive" role="alert">
              {formError()}
            </Text>
          </If>
        </View>
      </Dialog>
    </View>
  );
}
