import { Text } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Icon, type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "outline" | "danger";
export type ButtonSize = "sm" | "md";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80",
  secondary: "bg-secondary text-secondary-foreground hover:bg-accent active:bg-accent/80",
  ghost: "bg-transparent text-foreground hover:bg-hover active:bg-hover",
  outline: "border border-border bg-card text-foreground hover:bg-hover active:bg-hover",
  danger: "bg-destructive text-destructive-foreground hover:bg-destructive/90 active:bg-destructive/80",
};

const VARIANT_TEXT: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground",
  secondary: "text-secondary-foreground",
  ghost: "text-foreground",
  outline: "text-foreground",
  danger: "text-destructive-foreground",
};

const VARIANT_TINT: Record<ButtonVariant, string> = {
  primary: "tint-primary-foreground",
  secondary: "tint-secondary-foreground",
  ghost: "tint-foreground",
  outline: "tint-foreground",
  danger: "tint-destructive-foreground",
};

export function Button(props: {
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  disabled?: boolean;
  loading?: boolean;
  onPress?: () => void;
  class?: string;
  accessibilityLabel?: string;
  testID?: string;
}) {
  const variant = () => props.variant ?? "primary";
  const size = () => props.size ?? "md";
  const sizeClass = () => (size() === "sm" ? "h-7 gap-1.5 px-2.5" : "h-9 gap-2 px-3.5");
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled || props.loading}
      onPress={() => props.onPress?.()}
      class={`flex-row items-center justify-center rounded-(--radius-control) transition-all duration-150 motion-safe:active:scale-95 active:opacity-80 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${sizeClass()} ${VARIANT_CLASS[variant()]} ${props.class ?? ""}`}
    >
      <If when={!!props.icon && !props.loading}>
        <Icon name={props.icon!} size={size() === "sm" ? "sm" : "md"} tint={VARIANT_TINT[variant()]} />
      </If>
      <If when={props.loading}>
        <Icon name="refresh" size="sm" tint={VARIANT_TINT[variant()]} />
      </If>
      <If when={!!props.label}>
        <Text class={`${size() === "sm" ? "text-xs" : "text-sm"} font-semibold ${VARIANT_TEXT[variant()]}`}>
          {props.label}
        </Text>
      </If>
    </BaseButton>
  );
}

export function IconButton(props: {
  icon: IconName;
  label: string;
  variant?: "ghost" | "secondary" | "danger" | "outline";
  size?: "sm" | "md";
  disabled?: boolean;
  onPress?: () => void;
  testID?: string;
  class?: string;
}) {
  const variant = () => props.variant ?? "ghost";
  const bg = () => {
    switch (variant()) {
      case "secondary":
        return "bg-secondary hover:bg-accent";
      case "danger":
        return "hover:bg-destructive-soft active:bg-destructive/15";
      case "outline":
        return "border border-border bg-card hover:bg-hover";
      default:
        return "hover:bg-hover";
    }
  };
  const tint = () => {
    switch (variant()) {
      case "danger":
        return "tint-destructive";
      case "secondary":
      case "outline":
        return "tint-foreground";
      default:
        return "tint-muted-foreground";
    }
  };
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={() => props.onPress?.()}
      class={`items-center justify-center rounded-(--radius-control) transition motion-safe:active:scale-90 active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${props.size === "sm" ? "size-7" : "size-9"} ${bg()} ${props.class ?? ""}`}
    >
      <Icon name={props.icon} size={props.size === "sm" ? "sm" : "md"} tint={tint()} />
    </BaseButton>
  );
}
