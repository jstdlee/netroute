import { Switch as BaseSwitch } from "nsh/base";

export function Switch(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <BaseSwitch
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onChange={({ checked }) => props.onChange(checked)}
      trackClass="h-6 w-11 rounded-full border border-border bg-muted-foreground/35 p-0.5 transition-colors checked:border-primary checked:bg-primary disabled:opacity-40"
      thumbClass="size-5 rounded-full bg-card shadow-sm transition-transform checked:translate-x-5"
    />
  );
}
