import { Text, View, platform } from "nsh";
import { Button, IconButton } from "../ui/Button";
import { busyLabel, currentPage, refreshAll, isLoading, go } from "../store";
import { isDemo } from "../store";

function pageCopy(page: string): { title: string; subtitle: string } {
  switch (page) {
    case "adapters":
      return { title: "网卡", subtitle: "查看多网卡状态、地址、网关与接口跃点数" };
    case "routes":
      return { title: "路由表", subtitle: "增删改查 IPv4 / IPv6 路由，支持持久化与托管标记" };
    case "rules":
      return { title: "绑定规则", subtitle: "按目标网段或域名把流量固定到指定网卡" };
    case "diagnose":
      return { title: "诊断", subtitle: "查询目标命中路由、检查默认出口与 DNS 配置" };
    default:
      return { title: "仪表盘", subtitle: "网络状态一屏掌握" };
  }
}

export function TopBar() {
  const title = () => pageCopy(currentPage()).title;
  const subtitle = () => pageCopy(currentPage()).subtitle;
  const dragPad = () => (platform.os === "windows" ? "pr-36" : "pr-2");
  return (
    <View class={`h-11 flex-row items-center justify-between ${dragPad()}`} desktop={{ windowDrag: true }}>
      <Text class="text-xs text-muted-foreground">NetRoute / {title()}</Text>
    </View>
  );
}

export function PageHeader(props: {
  title: string;
  subtitle: string;
  actionLabel?: string;
  actionIcon?: "plus" | "refresh" | "play" | "shield" | "route";
  onAction?: () => void;
  secondaryLabel?: string;
  secondaryIcon?: "plus" | "refresh" | "play" | "stop" | "shield" | "route" | "folder";
  onSecondary?: () => void;
  showRefresh?: boolean;
}) {
  const busy = () => busyLabel();
  return (
    <View class="flex-row items-end justify-between gap-4 pb-4">
      <View class="flex-1 gap-1">
        <Text class="text-2xl font-semibold tracking-tight text-foreground">{props.title}</Text>
        <Text class="text-sm text-muted-foreground">{props.subtitle}</Text>
      </View>
      <View class="flex-row items-center gap-2">
        <If when={!!props.secondaryLabel}>
          <Button
            label={props.secondaryLabel}
            icon={props.secondaryIcon}
            variant="outline"
            disabled={!!busy()}
            onPress={() => props.onSecondary?.()}
          />
        </If>
        <If when={!!props.actionLabel}>
          <Button
            label={props.actionLabel}
            icon={props.actionIcon}
            variant="primary"
            disabled={!!busy()}
            loading={!!busy()}
            onPress={() => props.onAction?.()}
          />
        </If>
        <If when={props.showRefresh !== false}>
          <IconButton
            icon="refresh"
            label="刷新"
            variant="outline"
            disabled={!!busy() || isLoading()}
            onPress={() => void refreshAll()}
          />
        </If>
      </View>
    </View>
  );
}
