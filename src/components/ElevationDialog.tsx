import { Text, View } from "nsh";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { cancelElevation, confirmElevation, currentElevation } from "../store";

export function ElevationDialog() {
  return (
    <Dialog
      open={!!currentElevation()}
      onOpenChange={(open) => {
        if (!open) cancelElevation();
      }}
      title="需要管理员权限"
      subtitle="这个操作会修改系统网络配置"
      testID="elevation-dialog"
      footer={
        <View class="flex-row items-center gap-2">
          <Button label="取消" variant="ghost" onPress={() => cancelElevation()} />
          <Button
            label="以管理员身份重新运行"
            icon="shield"
            onPress={() => void confirmElevation()}
            testID="elevation-confirm"
          />
        </View>
      }
    >
      <View class="gap-3">
        <View class="flex-row items-center gap-2 rounded-(--radius-control) bg-warning-soft px-3 py-2">
          <Icon name="shield" size="sm" tint="tint-warning" />
          <Text class="flex-1 text-sm font-medium text-foreground">{currentElevation()?.label ?? ""}</Text>
        </View>
        <Text class="text-sm leading-relaxed text-muted-foreground">
          NetRoute 默认以普通权限运行。点击「以管理员身份重新运行」后，Windows 会弹出 UAC 确认；确认后应用将以管理员身份重启，并自动重新执行一次刚才失败的操作。
        </Text>
        <Text class="text-xs leading-relaxed text-muted-foreground">
          只重放这一次操作；重启后如果仍然失败，会给出具体错误。
        </Text>
      </View>
    </Dialog>
  );
}
