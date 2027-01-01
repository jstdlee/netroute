import { Scroll, signal, Text, View } from "nsh";
import { Button, IconButton } from "../ui/Button";
import { Card, SectionTitle } from "../ui/Card";
import { Badge, Dot } from "../ui/Badge";
import { Field } from "../ui/Field";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { Dialog } from "../ui/Dialog";
import { Icon, type IconName } from "../ui/Icon";
import { Empty, Spinner } from "../ui/Empty";
import { PageHeader } from "../components/TopBar";
import { allAdapters, busyLabel, isLoading, refreshAll, setAdapterDnsAction, setAdapterMetricAction } from "../store";
import type { Adapter } from "../types";

function kindLabel(kind: Adapter["kind"]): string {
  switch (kind) {
    case "wifi":
      return "Wi-Fi";
    case "ethernet":
      return "以太网";
    case "vpn":
      return "VPN / 隧道";
    case "virtual":
      return "虚拟网卡";
    default:
      return "其他";
  }
}

function kindIcon(kind: Adapter["kind"]): IconName {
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

function AddressRow(props: { label: string; value: string; mono?: boolean }) {
  return (
    <View class="flex-row items-center justify-between gap-2.5">
      <Text class="w-20 shrink-0 text-xs text-muted-foreground">{props.label}</Text>
      <View class="min-w-0 flex-1 items-end">
        <Text class={`text-right text-xs text-foreground ${props.mono === false ? "" : "font-mono"}`}>
          {props.value}
        </Text>
      </View>
    </View>
  );
}

export function Adapters() {
  const metricOpen = signal(false);
  const metricAdapter = signal<Adapter | null>(null);
  const metricFamily = signal<"IPv4" | "IPv6" | "Both">("IPv4");
  const metricAuto = signal(false);
  const metricValue = signal("25");
  const metricError = signal<string | null>(null);
  const dnsOpen = signal(false);
  const dnsAdapter = signal<Adapter | null>(null);
  const dnsServers = signal("");
  const dnsSuffix = signal("");
  const dnsError = signal<string | null>(null);

  function openDns(adapter: Adapter) {
    dnsAdapter.set(adapter);
    dnsServers.set(adapter.dns.join(", "));
    dnsSuffix.set(adapter.suffix ?? "");
    dnsError.set(null);
    dnsOpen.set(true);
  }

  async function submitDns() {
    const adapter = dnsAdapter();
    if (!adapter) return;
    const servers = dnsServers()
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const server of servers) {
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(server) && !server.includes(":")) {
        dnsError.set(`DNS 地址不合法：${server}`);
        return;
      }
    }
    dnsError.set(null);
    const ok = await setAdapterDnsAction(adapter.id, servers, dnsSuffix().trim());
    if (ok) dnsOpen.set(false);
  }

  function openMetric(adapter: Adapter) {
    metricAdapter.set(adapter);
    metricFamily.set("IPv4");
    metricAuto.set(false);
    metricValue.set(String(adapter.metric));
    metricError.set(null);
    metricOpen.set(true);
  }

  async function submitMetric() {
    const adapter = metricAdapter();
    if (!adapter) return;
    let value: number | null = null;
    if (!metricAuto()) {
      const n = Number(metricValue());
      if (!Number.isInteger(n) || n < 0 || n > 65535) {
        metricError.set("接口跃点数应为 0–65535 的整数");
        return;
      }
      value = n;
    }
    metricError.set(null);
    const ok = await setAdapterMetricAction(adapter.id, value, metricFamily());
    if (ok) metricOpen.set(false);
  }

  return (
    <View class="flex-1 gap-0">
      <PageHeader
        title="网卡"
        subtitle="所有物理与虚拟网络接口的实时状态"
        actionLabel="刷新"
        actionIcon="refresh"
        showRefresh={false}
        onAction={() => void refreshAll()}
      />
      <If when={isLoading() && allAdapters().length === 0}>
        <Card class="items-center py-8">
          <Spinner label="正在枚举网卡…" />
        </Card>
      </If>
      <If when={!(isLoading() && allAdapters().length === 0)}>
        <If
          when={allAdapters().length === 0}
          else={
            <Scroll class="flex-1" contentClass="gap-2.5 pb-3">
              <Each of={allAdapters()} key={(adapter) => adapter.id}>
                {(adapter) => (
                  <Card class="gap-2.5">
                    <View class="flex-row items-start justify-between gap-2.5">
                      <View class="flex-row flex-1 items-center gap-2">
                        <View class="size-8 items-center justify-center rounded-(--radius-control) bg-secondary">
                          <Icon name={kindIcon(adapter().kind)} size="lg" tint="tint-foreground" />
                        </View>
                        <View class="flex-1 gap-1">
                          <View class="flex-row items-center gap-2">
                            <Text class="text-base font-semibold text-foreground">{adapter().name}</Text>
                            <Badge label={kindLabel(adapter().kind)} tone="neutral" />
                            <If when={adapter().virtual}>
                              <Badge label="虚拟" tone="info" />
                            </If>
                          </View>
                          <Text class="text-xs text-muted-foreground">{adapter().description}</Text>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-2">
                        <View class="items-end gap-1.5">
                          <View class="flex-row items-center gap-2">
                            <Dot tone={adapter().status === "Up" ? "success" : adapter().status === "Disconnected" ? "warning" : "muted"} />
                            <Text class="text-sm font-medium text-foreground">{adapter().status}</Text>
                          </View>
                          <Text class="text-xs text-muted-foreground">{adapter().linkSpeed}</Text>
                        </View>
                        <IconButton
                          icon="globe"
                          label={`设置 ${adapter().name} DNS 与后缀`}
                          variant="outline"
                          onPress={() => openDns(adapter())}
                        />
                        <IconButton
                          icon="sliders"
                          label={`设置 ${adapter().name} 接口跃点数`}
                          variant="outline"
                          onPress={() => openMetric(adapter())}
                        />
                      </View>
                    </View>

                    <View class="flex-row gap-6">
                      <View class="flex-1 gap-2">
                        <SectionTitle title="地址与网关" />
                        <AddressRow label="接口索引" value={`${adapter().id}`} />
                        <AddressRow label="MAC" value={adapter().mac || "—"} />
                        <AddressRow label="IPv4" value={adapter().ipv4.join(", ") || "—"} />
                        <AddressRow label="IPv6" value={adapter().ipv6.join(", ") || "—"} />
                        <AddressRow label="网关 v4" value={adapter().gateway4 || "—"} />
                        <AddressRow label="网关 v6" value={adapter().gateway6 || "—"} />
                      </View>
                      <View class="flex-1 gap-2">
                        <SectionTitle title="DNS 与跃点数" />
                        <AddressRow label="DNS" value={adapter().dns.join(", ") || "—"} />
                        <AddressRow label="DNS 后缀" value={adapter().suffix || "—"} />
                        <AddressRow label="接口 metric" value={`IPv4 ${adapter().metric} · IPv6 ${adapter().metric6}`} />
                        <AddressRow label="绑定用途" value={adapter().status === "Up" ? "可作出口网卡" : "当前离线"} mono={false} />
                        <View class="mt-1 rounded-(--radius-control) bg-secondary p-2.5">
                          <Text class="text-xs leading-relaxed text-muted-foreground">
                            总路由代价 = 路由 metric + 接口 metric；同一前缀优先选总代价更低的路由。
                          </Text>
                        </View>
                      </View>
                    </View>
                  </Card>
                )}
              </Each>
            </Scroll>
          }
        >
          <Empty icon="network" title="没有检测到网卡" description="请确认系统网络服务正常，或点击刷新重试。">
            <Text class="text-sm text-muted-foreground">可尝试点击右上角刷新。</Text>
          </Empty>
        </If>
      </If>

      <Dialog
        open={metricOpen()}
        onOpenChange={(open) => metricOpen.set(open)}
        title="接口跃点数（metric）"
        subtitle={metricAdapter() ? `${metricAdapter()!.name} · 接口 #${metricAdapter()!.id}` : ""}
        testID="metric-dialog"
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="取消" variant="ghost" onPress={() => metricOpen.set(false)} />
            <Button
              label="保存"
              icon="check"
              disabled={!!busyLabel()}
              loading={!!busyLabel()}
              onPress={() => void submitMetric()}
              testID="metric-save"
            />
          </View>
        }
      >
        <View class="gap-2.5">
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">地址族</Text>
            <Segmented
              label="地址族"
              value={metricFamily()}
              onChange={(value) => metricFamily.set(value as "IPv4" | "IPv6" | "Both")}
              options={[
                { value: "IPv4", label: "IPv4" },
                { value: "IPv6", label: "IPv6" },
                { value: "Both", label: "两者" },
              ]}
              stretch={true}
            />
          </View>
          <View class="flex-row items-center justify-between rounded-(--radius-control) bg-secondary px-2.5 py-1.5">
            <View class="flex-1 gap-0.5">
              <Text class="text-sm font-medium text-foreground">自动跃点数</Text>
              <Text class="text-xs text-muted-foreground">由 Windows 按链路速率自动计算（AutomaticMetric）</Text>
            </View>
            <Switch checked={metricAuto()} onChange={(checked) => metricAuto.set(checked)} label="自动跃点数" />
          </View>
          <Field
            label="接口跃点数（InterfaceMetric）"
            value={metricValue()}
            onChange={(value) => metricValue.set(value.replace(/[^0-9]/g, ""))}
            placeholder="例如 10"
            help="总代价 = 接口 metric + 路由 metric；数值越小越优先。"
            disabled={metricAuto()}
            monospace={true}
            testID="metric-value"
          />
          <If when={!!metricError()}>
            <Text class="rounded-(--radius-control) bg-destructive-soft px-2.5 py-1 text-xs text-destructive" role="alert">
              {metricError()}
            </Text>
          </If>
          <Text class="rounded-(--radius-control) bg-primary-soft px-2.5 py-1 text-xs leading-relaxed text-muted-foreground">
            修改接口跃点数会改变既有路由的相对优先级，但不会改路由自身的 metric；需要管理员权限。
          </Text>
        </View>
      </Dialog>

      <Dialog
        open={dnsOpen()}
        onOpenChange={(open) => dnsOpen.set(open)}
        title="DNS 与连接后缀"
        subtitle={dnsAdapter() ? `${dnsAdapter()!.name} · 接口 #${dnsAdapter()!.id}` : ""}
        testID="dns-dialog"
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="取消" variant="ghost" onPress={() => dnsOpen.set(false)} />
            <Button
              label="保存"
              icon="check"
              disabled={!!busyLabel()}
              loading={!!busyLabel()}
              onPress={() => void submitDns()}
              testID="dns-save"
            />
          </View>
        }
      >
        <View class="gap-2.5">
          <Field
            label="DNS 服务器"
            value={dnsServers()}
            onChange={(value) => dnsServers.set(value)}
            placeholder="1.1.1.1, 8.8.8.8（留空 = 自动获取）"
            help="多个地址用逗号或空格分隔；留空会重置为自动获取（DHCP）。"
            monospace={true}
            testID="dns-servers"
          />
          <Field
            label="连接特定 DNS 后缀"
            value={dnsSuffix()}
            onChange={(value) => dnsSuffix.set(value)}
            placeholder="例如 corp.local"
            help="对应 Set-DnsClient -ConnectionSpecificSuffix；留空表示不设置。"
            monospace={true}
            testID="dns-suffix"
          />
          <If when={!!dnsError()}>
            <Text class="rounded-(--radius-control) bg-destructive-soft px-2.5 py-1 text-xs text-destructive" role="alert">
              {dnsError()}
            </Text>
          </If>
          <Text class="rounded-(--radius-control) bg-primary-soft px-2.5 py-1 text-xs leading-relaxed text-muted-foreground">
            使用 Set-DnsClientServerAddress / Set-DnsClient 写入；需要管理员权限。修改 DNS 可能影响解析与现有连接。
          </Text>
        </View>
      </Dialog>
    </View>
  );
}
