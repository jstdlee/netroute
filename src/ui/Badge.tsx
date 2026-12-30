import { Text, View } from "nsh";

export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger" | "info";

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "bg-secondary text-secondary-foreground",
  primary: "bg-primary-soft text-primary",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-destructive-soft text-destructive",
  info: "bg-info-soft text-info",
};

export function Badge(props: { label: string; tone?: BadgeTone; class?: string }) {
  return (
    <View
      class={`shrink-0 flex-row items-center rounded-full px-2 py-0.5 ${TONE_CLASS[props.tone ?? "neutral"]} ${props.class ?? ""}`}
    >
      <Text class="text-xs font-semibold">{props.label}</Text>
    </View>
  );
}

export function Dot(props: { tone?: "success" | "warning" | "danger" | "muted" }) {
  const color = () => {
    switch (props.tone ?? "muted") {
      case "success":
        return "bg-success";
      case "warning":
        return "bg-warning";
      case "danger":
        return "bg-destructive";
      default:
        return "bg-muted-foreground";
    }
  };
  return <View class={`size-2 rounded-full ${color()}`} />;
}
