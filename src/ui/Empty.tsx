import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { Icon, type IconName } from "./Icon";

export function Empty(props: {
  icon: IconName;
  title: string;
  description: string;
  children?: JSX.Element;
}) {
  return (
    <View class="flex-1 items-center justify-center gap-3 p-8">
      <View class="size-12 items-center justify-center rounded-full bg-secondary">
        <Icon name={props.icon} size="lg" tint="tint-muted-foreground" />
      </View>
      <View class="items-center gap-1">
        <Text class="text-base font-semibold text-foreground">{props.title}</Text>
        <Text class="max-w-80 text-center text-sm text-muted-foreground">{props.description}</Text>
      </View>
      {props.children}
    </View>
  );
}

export function Spinner(props: { label?: string }) {
  return (
    <View class="flex-row items-center gap-2">
      <Icon name="refresh" size="sm" tint="tint-muted-foreground" />
      <Text class="text-sm text-muted-foreground">{props.label ?? "加载中…"}</Text>
    </View>
  );
}
