import { Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Icon, type IconName } from "../ui/Icon";
import { currentToast, dismissToast } from "../store";

function toneOf(kind: string): { tint: string; icon: IconName; border: string } {
  switch (kind) {
    case "success":
      return { tint: "tint-success", icon: "checkCircle", border: "border-success/40" };
    case "error":
      return { tint: "tint-destructive", icon: "alert", border: "border-destructive/40" };
    default:
      return { tint: "tint-info", icon: "info", border: "border-info/40" };
  }
}

export function ToastHost() {
  return (
    <If when={currentToast()}>
      {(toast) => (
        <View class="absolute bottom-6 right-6 z-50">
          <View
            class={`flex-row items-center gap-2.5 rounded-(--radius-card) border bg-card px-4 py-3 shadow-card ${toneOf(toast().kind).border}`}
            accessibilityLabel={toast().text}
            role="alert"
          >
            <Icon name={toneOf(toast().kind).icon} size="md" tint={toneOf(toast().kind).tint} />
            <Text class="max-w-80 text-sm text-foreground">{toast().text}</Text>
            <BaseButton
              accessibilityLabel="关闭通知"
              onPress={() => dismissToast()}
              class="ml-1 items-center justify-center rounded-full p-1 hover:bg-hover active:opacity-70"
            >
              <Icon name="close" size="sm" tint="tint-muted-foreground" />
            </BaseButton>
          </View>
        </View>
      )}
    </If>
  );
}
