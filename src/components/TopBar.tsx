import { Text, View, platform } from "nsh";
import { Button, IconButton } from "../ui/Button";
import { busyLabel, isLoading, refreshAll } from "../store";

export function TopBar() {
  const dragPad = () => (platform.os === "windows" ? "pr-36" : "pr-2");
  return (
    <View class={`h-6 ${dragPad()}`} desktop={{ windowDrag: true }} />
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
    <View class="flex-row items-center justify-between gap-3 pb-2">
      <View class="flex-1 gap-1">
        <Text class="text-lg font-semibold tracking-tight text-foreground">{props.title}</Text>
        <Text class="text-xs text-muted-foreground">{props.subtitle}</Text>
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
