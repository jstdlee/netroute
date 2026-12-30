import { View } from "nsh";
import { Input as BaseInput } from "nsh/base";
import { Icon } from "./Icon";

export function SearchInput(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  class?: string;
  testID?: string;
}) {
  return (
    <View class={`h-10 flex-row items-center gap-2 rounded-(--radius-control) border border-input bg-field px-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-ring ${props.class ?? ""}`}>
      <Icon name="search" size="sm" tint="tint-muted-foreground" />
      <BaseInput
        testID={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.label}
        onChange={({ value }) => props.onChange(value)}
        class="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground"
      />
    </View>
  );
}
