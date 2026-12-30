import { Text, View } from "nsh";
import { Input as BaseInput } from "nsh/base";

export function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  help?: string;
  error?: string | null;
  disabled?: boolean;
  monospace?: boolean;
  onSubmit?: () => void;
  testID?: string;
}) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text>
      <BaseInput
        testID={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={props.onSubmit ? ({ text }) => props.onSubmit?.() : undefined}
        accessibilityLabel={props.label}
        class={`h-10 w-full rounded-(--radius-control) border border-input bg-field px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-ring disabled:opacity-50 ${props.monospace ? "font-mono" : ""}`}
      />
      <If when={!!(props.error ?? props.help)}>
        <Text class={`text-xs ${props.error ? "text-destructive" : "text-muted-foreground"}`}>
          {props.error ?? props.help}
        </Text>
      </If>
    </View>
  );
}
