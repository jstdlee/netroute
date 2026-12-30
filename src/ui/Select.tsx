import { Text, View } from "nsh";
import { Select as BaseSelect } from "nsh/base";
import { Icon } from "./Icon";

export interface SelectOption {
  value: string;
  title: string;
  disabled?: boolean;
}

export function Select(props: {
  label: string;
  items: SelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  testID?: string;
  class?: string;
}) {
  const selectedTitle = () => {
    const found = props.items.find((item) => item.value === props.value);
    return found?.title ?? "";
  };
  return (
    <BaseSelect
      testID={props.testID}
      items={props.items}
      value={props.value}
      disabled={props.disabled}
      onChange={({ value }) => {
        if (typeof value === "string") props.onChange(value);
      }}
      accessibilityLabel={props.label}
      offset={6}
      popupClass="rounded-(--radius-control) border border-border bg-popover p-1 text-popover-foreground shadow-card"
      itemClass="rounded-(--radius-inset) px-3 py-2 text-sm text-popover-foreground hover:bg-hover focus:bg-accent focus:text-accent-foreground selected:bg-selected selected:text-foreground disabled:opacity-40"
      trigger={
        <View
          class={`h-10 w-full flex-row items-center justify-between gap-2 rounded-(--radius-control) border border-input bg-field px-3 hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${props.class ?? ""}`}
        >
          <Text class={`text-sm ${props.value ? "text-foreground" : "text-muted-foreground"}`}>
            {selectedTitle() || props.placeholder || "请选择"}
          </Text>
          <Icon name="chevronDown" size="sm" tint="tint-muted-foreground" />
        </View>
      }
    />
  );
}
