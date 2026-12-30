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
      class={`rounded-(--radius-card) border border-border/70 bg-card shadow-card ${props.padded === false ? "" : "p-4"} ${props.class ?? ""}`}
    >
      {props.children}
    </View>
  );
}

export function SectionTitle(props: { title: string; subtitle?: string; class?: string }) {
  return (
    <View class={`gap-0.5 ${props.class ?? ""}`}>
      <Text class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{props.title}</Text>
      <If when={!!props.subtitle}>
        <Text class="text-sm text-muted-foreground">{props.subtitle}</Text>
      </If>
    </View>
  );
}
