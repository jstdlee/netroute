import { Scroll, Text, View } from "nsh";
import { Button } from "../ui/Button";
import { Card, SectionTitle } from "../ui/Card";
import { Badge, Dot } from "../ui/Badge";
import { Icon, type IconName } from "../ui/Icon";
import { Spinner } from "../ui/Empty";
import { PageHeader } from "../components/TopBar";
import {
  allAdapters,
  allRoutes,
  allRules,
  doctorReport,
  go,
  isLoading,
} from "../store";
import type { Adapter } from "../types";

function adapterIcon(kind: Adapter["kind"]): IconName {
  switch (kind) {
    case "wifi":
      return "wifi";
    case "ethernet":
      return "ethernet";
    case "vpn":
      return "lock";
    case "virtual":
      return "layers";
    default:
      return "globe";
  }
}

function StatCard(props: { icon: IconName; label: string; value: string; hint: string; tone: string }) {
  return (
    <Card class="flex-1 gap-3">
      <View class="flex-row items-center justify-between">
        <Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text>
        <View class={`size-8 items-center justify-center rounded-full ${props.tone}`}>
          <Icon name={props.icon} size="md" tint="tint-primary" />
        </View>
      </View>
      <View class="gap-0.5">
        <Text class="text-2xl font-semibold tabular-nums text-foreground">{props.value}</Text>
        <Text class="text-xs text-muted-foreground">{props.hint}</Text>
      </View>
    </Card>
  );
}

export function Dashboard() {
  const upCount = () => allAdapters().filter((a) => a.status === "Up").length;
  const enabledRules = () => allRules().filter((r) => r.enabled).length;
  const managedCount = () => allRoutes().filter((r) => r.managed).length;
  const report = () => doctorReport();
  const default4 = () => report()?.default4 ?? null;
  const default6 = () => report()?.default6 ?? null;

  return (
    <Scroll class="flex-1" contentClass="gap-5 pb-4">
      <PageHeader title="仪表盘" subtitle="多网卡、路由表与绑定规则一屏掌握" />

      <If when={isLoading() && allAdapters().length === 0}>
        <Card class="items-center py-10">
          <Spinner label="正在读取网络配置…" />
        </Card>
      </If>

      <If when={!(isLoading() && allAdapters().length === 0)}>
        <View class="gap-5">
          <Card class="border-primary/20 bg-primary-soft">
            <View class="flex-row items-center justify-between gap-4">
              <View class="flex-1 gap-1.5">
                <Text class="text-lg font-semibold text-foreground">把流量指到正确的网卡</Text>
                <Text class="text-sm leading-relaxed text-muted-foreground">
                  用网段或域名规则绑定出口网卡，支持路由 CRUD、持久化、快照与 CLI 自动化。
                </Text>
              </View>
              <View class="flex-row items-center gap-2">
                <Button label="管理路由" icon="route" variant="primary" onPress={() => go("routes")} />
                <Button label="绑定规则" icon="shield" variant="outline" onPress={() => go("rules")} />
              </View>
            </View>
          </Card>

          <View class="flex-row gap-4">
            <StatCard
              icon="network"
              label="在线网卡"
              value={`${upCount()} / ${allAdapters().length}`}
              hint="状态为 Up 的网络接口"
              tone="bg-primary-soft"
            />
            <StatCard
              icon="route"
              label="活动路由"
              value={`${allRoutes().length}`}
              hint={`其中 ${managedCount()} 条由 NetRoute 托管`}
              tone="bg-success-soft"
            />
            <StatCard
              icon="shield"
              label="绑定规则"
              value={`${enabledRules()} / ${allRules().length}`}
              hint="已启用 / 全部规则"
              tone="bg-warning-soft"
            />
            <StatCard
              icon="plug"
              label="默认出口"
              value={default4()?.interfaceAlias ?? "未设置"}
              hint={default4() ? `下一跳 ${default4()!.nextHop} · metric ${default4()!.metric}` : "没有 IPv4 默认路由"}
              tone="bg-info-soft"
            />
          </View>

          <View class="flex-row gap-5">
            <Card class="flex-1 gap-3">
              <SectionTitle title="默认路由" subtitle="IPv4 / IPv6 出口" />
              <If when={!!default4()} else={<Text class="text-sm text-muted-foreground">未找到 IPv4 默认路由</Text>}>
                <View class="flex-row items-center justify-between rounded-(--radius-control) bg-secondary px-3 py-2.5">
                  <View class="flex-row items-center gap-2.5">
                    <Badge label="IPv4" tone="primary" />
                    <Text class="font-mono text-sm font-semibold text-foreground">0.0.0.0/0</Text>
                    <Icon name="arrowRight" size="sm" tint="tint-muted-foreground" />
                    <Text class="font-mono text-sm text-foreground">{default4()!.nextHop}</Text>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs text-muted-foreground">{default4()!.interfaceAlias}</Text>
                    <Badge label={`metric ${default4()!.metric}`} />
                  </View>
                </View>
              </If>
              <If when={!!default6()}>
                <View class="flex-row items-center justify-between rounded-(--radius-control) bg-secondary px-3 py-2.5">
                  <View class="flex-row items-center gap-2.5">
                    <Badge label="IPv6" tone="info" />
                    <Text class="font-mono text-sm font-semibold text-foreground">::/0</Text>
                    <Icon name="arrowRight" size="sm" tint="tint-muted-foreground" />
                    <Text class="font-mono text-sm text-foreground">{default6()!.nextHop}</Text>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs text-muted-foreground">{default6()!.interfaceAlias}</Text>
                    <Badge label={`metric ${default6()!.metric}`} />
                  </View>
                </View>
              </If>
            </Card>

            <Card class="flex-1 gap-3">
              <View class="flex-row items-center justify-between">
                <SectionTitle title="网卡快照" subtitle="按状态与跃点数排序" />
                <Button label="全部网卡" variant="ghost" size="sm" onPress={() => go("adapters")} />
              </View>
              <Each of={allAdapters().slice(0, 3)} key={(a) => a.id}>
                {(adapter) => (
                  <View class="flex-row items-center justify-between gap-3">
                    <View class="flex-row items-center gap-2.5">
                      <View class="size-8 items-center justify-center rounded-full bg-secondary">
                        <Icon name={adapterIcon(adapter().kind)} size="md" tint="tint-muted-foreground" />
                      </View>
                      <View class="gap-0.5">
                        <Text class="text-sm font-medium text-foreground">{adapter().name}</Text>
                        <Text class="font-mono text-xs text-muted-foreground">
                          {adapter().ipv4[0] ?? adapter().ipv6[0] ?? "无地址"}
                        </Text>
                      </View>
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Dot tone={adapter().status === "Up" ? "success" : "muted"} />
                      <Text class="text-xs text-muted-foreground">{adapter().status}</Text>
                    </View>
                  </View>
                )}
              </Each>
            </Card>
          </View>

          <View class="flex-row gap-5">
            <Card class="flex-1 gap-3">
              <View class="flex-row items-center justify-between">
                <SectionTitle title="绑定规则" subtitle="按目标网段 / 域名固定出口" />
                <Button label="管理规则" variant="ghost" size="sm" onPress={() => go("rules")} />
              </View>
              <If when={allRules().length === 0} else={<View class="gap-2.5">
                <Each of={allRules().slice(0, 3)} key={(r) => r.id}>
                  {(rule) => (
                    <View class="flex-row items-center justify-between gap-3 rounded-(--radius-control) bg-secondary px-3 py-2">
                      <View class="flex-row items-center gap-2.5">
                        <Badge label={rule().matchType === "cidr" ? "网段" : "域名"} tone={rule().matchType === "cidr" ? "primary" : "info"} />
                        <Text class="font-mono text-sm text-foreground">{rule().match}</Text>
                      </View>
                      <View class="flex-row items-center gap-2">
                        <Icon name="arrowRight" size="sm" tint="tint-muted-foreground" />
                        <Text class="text-xs text-muted-foreground">
                          {allAdapters().find((a) => a.id === rule().interfaceIndex)?.name ?? `if${rule().interfaceIndex}`}
                        </Text>
                        <Badge label={rule().enabled ? "启用" : "停用"} tone={rule().enabled ? "success" : "neutral"} />
                      </View>
                    </View>
                  )}
                </Each>
              </View>}>
                <Text class="text-sm text-muted-foreground">还没有绑定规则，去「绑定规则」页新建一条。</Text>
              </If>
            </Card>

            <Card class="flex-1 gap-3">
              <SectionTitle title="CLI 快速上手" subtitle="GUI 与 CLI 共用同一个 PowerShell 核心" />
              <View class="gap-2 rounded-(--radius-control) bg-secondary p-3">
                <Text class="font-mono text-xs text-muted-foreground">
                  netroute routes list --json
                </Text>
                <Text class="font-mono text-xs text-muted-foreground">
                  netroute routes add --destination 10.20.0.0/16 --interface-index 7 --next-hop 10.0.0.1
                </Text>
                <Text class="font-mono text-xs text-muted-foreground">
                  netroute rules add --name "OpenAI" --match-type domain --match api.openai.com --interface-index 23
                </Text>
                <Text class="font-mono text-xs text-muted-foreground">
                  netroute rules apply --json
                </Text>
              </View>
              <Text class="text-xs leading-relaxed text-muted-foreground">
                命令行入口在应用目录的 scripts\netroute.cmd；路由与规则修改需要管理员权限。
              </Text>
            </Card>
          </View>
        </View>
      </If>
    </Scroll>
  );
}
