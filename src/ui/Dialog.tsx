import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { IconButton } from "./Button";

export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  children?: JSX.Element;
  footer?: JSX.Element;
  widthClass?: string;
  testID?: string;
}) {
  return (
    <BaseDialog
      testID={props.testID}
      open={props.open}
      onOpenChange={({ open }) => props.onOpenChange(open)}
      accessibilityLabel={props.title}
      closeOnEscape={true}
      closeOnBackdropPress={true}
      backdropClass="bg-scrim"
      style={{ margin: "auto" }}
      class={`max-w-full rounded-(--radius-card) border border-border bg-card p-5 shadow-card ${props.widthClass ?? "w-120"}`}
    >
      <View class="gap-4">
        <View class="flex-row items-start justify-between gap-3">
          <View class="flex-1 gap-0.5">
            <Text class="text-lg font-semibold text-foreground">{props.title}</Text>
            <If when={!!props.subtitle}>
              <Text class="text-sm text-muted-foreground">{props.subtitle}</Text>
            </If>
          </View>
          <IconButton icon="close" label="关闭" size="sm" onPress={() => props.onOpenChange(false)} />
        </View>
        {props.children}
        <If when={!!props.footer}>
          <View class="flex-row items-center justify-end gap-2 border-t border-border pt-4">{props.footer}</View>
        </If>
      </View>
    </BaseDialog>
  );
}
