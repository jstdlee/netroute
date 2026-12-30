import { Text } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import { Icon, type IconName } from "./Icon";

export interface SegmentedOption {
  value: string;
  label: string;
  icon?: IconName;
}

export function Segmented(props: {
  label: string;
  options: SegmentedOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  class?: string;
  stretch?: boolean;
}) {
  return (
    <ToggleGroup
      axis="horizontal"
      disabled={props.disabled}
      class={`flex-row items-center gap-0.5 rounded-(--radius-control) border border-border bg-secondary p-0.5 ${props.class ?? ""}`}
    >
      <Each of={props.options} key={(option) => option.value}>
        {(option) => (
          <Toggle
            pressed={props.value === option().value}
            disabled={props.disabled}
            accessibilityLabel={option().label}
            onChange={() => props.onChange(option().value)}
            class={`h-8 flex-row items-center justify-center gap-1.5 rounded-(--radius-inset) px-3 text-muted-foreground hover:text-foreground active:opacity-75 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm ${props.stretch ? "flex-1" : ""}`}
          >
            <If when={!!option().icon}>
              <Icon
                name={option().icon!}
                size="sm"
                tint={props.value === option().value ? "tint-foreground" : "tint-muted-foreground"}
              />
            </If>
            <Text class="text-xs font-semibold">{option().label}</Text>
          </Toggle>
        )}
      </Each>
    </ToggleGroup>
  );
}
