import { Text, View } from "nsh";
import type { JSX } from "nsh";

export function Card(props: {
  children?: JSX.Element;
  class?: string;
  padded?: boolean;
  onPress?: () => void;
}) {
  return (
    <View
      onPress={props.onPress ? () => props.onPress?.() : undefined}
      class={`rounded-(--radius-card) border border-border/70 bg-card shadow-card ${props.padded === false ? "" : "p-3"} ${props.onPress ? "cursor-pointer transition-colors duration-150 hover:border-primary/40 hover:bg-card/90 active:opacity-80 focus-visible:ring-2 focus-visible:ring-ring" : ""} ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}

export function SectionTitle(props: { title: string; subtitle?: string; class?: string }) {
  return (
    <View class={`gap-0.5 ${props.class ?? ""}`}>
      <Text class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{props.title}</Text>
      <If when={!!props.subtitle}>
        <Text class="text-xs text-muted-foreground">{props.subtitle}</Text>
      </If>
    </View>
  );
}
