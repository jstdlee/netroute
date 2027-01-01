import { Scroll, signal, Text, View } from "nsh";
import { AlertDialog } from "nsh/base";
import { Button, IconButton } from "../ui/Button";
import { Card, SectionTitle } from "../ui/Card";
import { Badge } from "../ui/Badge";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Empty";
import { PageHeader } from "../components/TopBar";
import type { AuditEntry } from "../types";
import {
  allAdapters,
  allLocked,
  allRoutes,
  auditLog,
  busyLabel,
  currentLockStatus,
  currentNettest,
  doctorReport,
  exportRoutesAction,
  exportedPath,
  isLoading,
  isDemo,
  isLockWatcherActive,
  reconcileNow,
  refreshAll,
  removeRoute,
  restoreSnapshotNow,
  runDiagnose,
  runNettest,
  saveSnapshotNow,
} from "../store";

export function Diagnose() {
  const target = signal("");
  const netTarget = signal("");
  const netPort = signal("443");
  const auditDetail = signal<AuditEntry | null>(null);
  const setAuditDetail = (entry: AuditEntry | null) => auditDetail.set(entry);
  const report = () => doctorReport();

  const defaultRoutes = () => {
    const adapters = allAdapters();
    return allRoutes()
      .filter((r) => r.destination === "0.0.0.0/0" || r.destination === "::/0")
      .map((route) => {
        const ifaceMetric = adapters.find((a) => a.id === route.interfaceIndex)?.metric ?? 0;
        return { route, effectiveMetric: route.metric + ifaceMetric };
      })
      .sort((a, b) => a.effectiveMetric - b.effectiveMetric || a.route.family.localeCompare(b.route.family));
  };

  const activeDefaultId = (family: string) => defaultRoutes().find((d) => d.route.family === family)?.route.id ?? null;

  async function submit() {
    await runDiagnose(target().trim());
  }

  async function disableDefault(routeId: string) {
    const found = defaultRoutes().find((d) => d.route.id === routeId);
    if (!found) return;
    const answer = await AlertDialog.show({
      title: `禁用默认路由 ${found.route.destination}？`,
      description: `将从 ${found.route.interfaceAlias} (#${found.route.interfaceIndex}) 删除默认路由。若它是当前唯一默认出口，可能导致断网。`,
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "disable", label: "禁用", role: "destructive" },
      ],
    });
    if (answer.action === "disable") await removeRoute(found.route, true);
  }

  async function runNet(kind: "ping" | "traceroute" | "port" | "dns") {
    const value = netTarget().trim();
    if (!value) return;
    const portNumber = kind === "port" ? Number(netPort()) : undefined;
    await runNettest(kind, value, portNumber);
  }

  return (
    <View class="flex-1 gap-0">
      <PageHeader
        title="诊断"
        subtitle="查询目标命中路由、检查默认出口、连通性与操作审计"
        actionLabel="重新诊断"
        actionIcon="refresh"
        showRefresh={false}
        onAction={() => void refreshAll()}
      />

      <If when={!report() && isLoading()}>
        <Card class="items-center py-8">
          <Spinner label="正在诊断…" />
        </Card>
      </If>

      <If when={!!report()}>
        <Scroll class="flex-1" contentClass="gap-2.5 pb-3">
          <Card class="gap-2">
            <SectionTitle title="路由命中查询" subtitle="输入目标 IP，查看系统会走哪张网卡与下一跳" />
            <View class="flex-row items-end gap-2">
              <Field
                label="目标 IP"
                value={target()}
                onChange={(value) => target.set(value)}
                placeholder="例如 1.1.1.1"
                monospace={true}
                onSubmit={() => void submit()}
                testID="diagnose-target"
              />
              <Button
                label="查询路由"
                icon="play"
                disabled={!!busyLabel()}
                loading={!!busyLabel()}
                onPress={() => void submit()}
                testID="diagnose-run"
              />
            </View>
            <If when={report()!.resolved}>
              {(resolved) => (
                <View class={`gap-2 rounded-(--radius-control) p-2.5 ${resolved().error ? "bg-destructive-soft" : "bg-secondary"}`}>
                  <If when={!!resolved().error}>
                    <Text class="text-sm text-destructive">{resolved().error}</Text>
                  </If>
                  <If when={!resolved().error}>
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-2">
                        <Badge label={resolved().target} tone="primary" />
                        <Text class="text-xs text-muted-foreground">命中</Text>
                        <Text class="font-mono text-sm font-semibold text-foreground">{resolved().destinationPrefix}</Text>
                      </View>
                      <View class="flex-row items-center gap-2">
                        <Text class="text-sm font-medium text-foreground">{resolved().interfaceAlias}</Text>
                        <Badge label={`#${resolved().interfaceIndex}`} />
                        <Badge label={`metric ${resolved().routeMetric}`} />
                      </View>
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Text class="text-xs text-muted-foreground">下一跳</Text>
                      <Text class="font-mono text-sm text-foreground">{resolved().nextHop}</Text>
                      <Text class="text-xs text-muted-foreground">· 协议 {resolved().protocol}</Text>
                    </View>
                  </If>
                </View>
              )}
            </If>
          </Card>

          <Card class="gap-2">
            <SectionTitle title="默认路由竞争" subtitle="同一前缀按「接口 metric + 路由 metric」选优，总代价最低者生效" />
            <If when={defaultRoutes().length === 0} else={<View class="gap-2">
              <Each of={defaultRoutes()} key={(d) => d.route.id}>
                {(item) => (
                  <View class="flex-row items-center justify-between gap-2 rounded-(--radius-control) bg-secondary px-2.5 py-1.5">
                    <View class="flex-row flex-1 items-center gap-2">
                      <Badge label={item().route.family} tone={item().route.family === "IPv4" ? "primary" : "info"} />
                      <Text class="font-mono text-sm font-semibold text-foreground">{item().route.destination}</Text>
                      <Text class="text-xs text-muted-foreground">→</Text>
                      <Text class="font-mono text-sm text-foreground">{item().route.nextHop}</Text>
                      <Text class="text-xs text-muted-foreground">
                        · {item().route.interfaceAlias} (#{item().route.interfaceIndex}) · 路由 {item().route.metric} + 接口{" "}
                        {item().effectiveMetric - item().route.metric} = 总代价 {item().effectiveMetric}
                      </Text>
                      <If when={activeDefaultId(item().route.family) === item().route.id}>
                        <Badge label="当前生效" tone="success" />
                      </If>
                      <If when={item().route.locked}>
                        <Badge label="已锁定" tone="warning" />
                      </If>
                    </View>
                    <Button
                      label="禁用"
                      variant="outline"
                      size="sm"
                      disabled={item().route.locked || !!busyLabel()}
                      onPress={() => void disableDefault(item().route.id)}
                    />
                  </View>
                )}
              </Each>
            </View>}>
              <Text class="text-sm text-muted-foreground">没有默认路由（0.0.0.0/0 或 ::/0）。</Text>
            </If>
          </Card>

          <Card class="gap-2">
            <SectionTitle title="连通性测试" subtitle="Ping、TCP 端口、DNS 解析与 traceroute（traceroute 较慢，最长约 15 秒）" />
            <View class="flex-row flex-wrap items-end gap-2">
              <View class="flex-1">
                <Field
                  label="目标主机 / 域名"
                  value={netTarget()}
                  onChange={(value) => netTarget.set(value)}
                  placeholder="例如 1.1.1.1 或 api.openai.com"
                  monospace={true}
                  testID="nettest-target"
                />
              </View>
              <View class="w-24">
                <Field
                  label="端口"
                  value={netPort()}
                  onChange={(value) => netPort.set(value.replace(/[^0-9]/g, ""))}
                  placeholder="443"
                  monospace={true}
                  testID="nettest-port"
                />
              </View>
              <Button label="Ping" icon="activity" variant="outline" disabled={!!busyLabel()} onPress={() => void runNet("ping")} />
              <Button label="端口" icon="plug" variant="outline" disabled={!!busyLabel()} onPress={() => void runNet("port")} />
              <Button label="DNS" icon="globe" variant="outline" disabled={!!busyLabel()} onPress={() => void runNet("dns")} />
              <Button label="路由追踪" icon="route" variant="outline" disabled={!!busyLabel()} onPress={() => void runNet("traceroute")} />
            </View>
            <If when={currentNettest()}>
              {(result) => (
                <View class="gap-2 rounded-(--radius-control) bg-secondary p-2.5">
                  <View class="flex-row items-center gap-2">
                    <Icon
                      name={result().success ? "checkCircle" : "alert"}
                      size="sm"
                      tint={result().success ? "tint-success" : "tint-destructive"}
                    />
                    <Text class="text-sm font-medium text-foreground">{result().summary}</Text>
                  </View>
                  <If when={result().records.length > 0}>
                    <Each of={result().records} key={(r, i) => `${r.value}-${i}`}>
                      {(record) => (
                        <View class="flex-row items-center gap-2">
                          <Badge label={record().type ?? "DNS"} tone="info" />
                          <Text class="font-mono text-xs text-foreground">{record().value}</Text>
                          <If when={!!record().ttl}>
                            <Text class="text-xs text-muted-foreground">TTL {record().ttl}s</Text>
                          </If>
                        </View>
                      )}
                    </Each>
                  </If>
                  <If when={result().lines.length > 0}>
                    <View class="gap-0.5 rounded-(--radius-inset) bg-card p-2">
                      <Each of={result().lines}>
                        {(line) => <Text class="font-mono text-xs text-muted-foreground">{line()}</Text>}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </If>
          </Card>

          <Card class="gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <SectionTitle
                title="路由锁定"
                subtitle={
                  allLocked().length === 0
                    ? "还没有锁定的路由；在路由表点锁形按钮启用自动重锁"
                    : `${allLocked().length} 条路由已锁定 · ${
                        isLockWatcherActive()
                          ? "后台守护运行中"
                          : isDemo()
                            ? "演示模式：不启动后台守护"
                            : "守护未运行（需以管理员身份运行）"
                      }`
                }
              />
              <View class="flex-row items-center gap-2">
                <If when={allLocked().length > 0 && !isLockWatcherActive() && !isDemo()}>
                  <Badge label="守护未运行" tone="warning" />
                </If>
                <Button
                  label="立即重新锁定"
                  icon="refresh"
                  variant="outline"
                  disabled={!!busyLabel() || allLocked().length === 0}
                  loading={!!busyLabel()}
                  onPress={() => void reconcileNow()}
                  testID="reconcile-now"
                />
              </View>
            </View>
            <If when={allLocked().length > 0}>
              <View class="gap-2">
                <Each of={allLocked()} key={(lock) => lock.key}>
                  {(lock) => (
                    <View class="flex-row items-center justify-between gap-2 rounded-(--radius-control) bg-secondary px-2.5 py-1">
                      <View class="flex-row items-center gap-2">
                        <Icon
                          name={lock().lastResult === "ok" ? "lock" : "alert"}
                          size="sm"
                          tint={lock().lastResult === "ok" ? "tint-success" : "tint-destructive"}
                        />
                        <Text class="font-mono text-xs text-foreground">{lock().destination}</Text>
                        <Text class="text-xs text-muted-foreground">→ {lock().nextHop}</Text>
                      </View>
                      <View class="flex-row items-center gap-2">
                        <Badge label={`metric ${lock().metric}`} />
                        <Badge
                          label={lock().lastResult === "ok" ? "锁定正常" : "锁定失败"}
                          tone={lock().lastResult === "ok" ? "success" : "danger"}
                        />
                      </View>
                    </View>
                  )}
                </Each>
                <If when={!!currentLockStatus()}>
                  <Text class="text-xs text-muted-foreground">
                    最近检查：{currentLockStatus()!.message}（{currentLockStatus()!.at.slice(0, 19).replace("T", " ")}）
                  </Text>
                </If>
              </View>
            </If>
          </Card>

          <View class="flex-row gap-2.5">
            <Card class="flex-1 gap-2">
              <SectionTitle title="健康检查" subtitle={`生成时间 ${report()!.generatedAt.slice(0, 19).replace("T", " ")}`} />
              <Each of={report()!.checks} key={(check) => check.name}>
                {(check) => (
                  <View class="flex-row items-start gap-2">
                    <Icon
                      name={check().ok ? "checkCircle" : "alert"}
                      size="md"
                      tint={check().ok ? "tint-success" : "tint-warning"}
                    />
                    <View class="flex-1 gap-0.5">
                      <Text class="text-sm font-medium text-foreground">{check().name}</Text>
                      <Text class="text-xs leading-relaxed text-muted-foreground">{check().detail}</Text>
                    </View>
                  </View>
                )}
              </Each>
            </Card>

            <Card class="flex-1 gap-2">
              <SectionTitle title="配置快照与导出" subtitle="保存当前路由表与规则，或导出脚本 / CSV / JSON" />
              <View class="flex-row flex-wrap items-center gap-2">
                <Button label="保存快照" icon="folder" variant="outline" size="sm" disabled={!!busyLabel()} onPress={() => void saveSnapshotNow()} />
                <Button label="恢复最新快照" icon="refresh" variant="outline" size="sm" disabled={!!busyLabel()} onPress={() => void restoreSnapshotNow()} />
                <Button label="导出 route 脚本" icon="copy" variant="outline" size="sm" disabled={!!busyLabel()} onPress={() => void exportRoutesAction("script")} />
                <Button label="导出 CSV" icon="copy" variant="outline" size="sm" disabled={!!busyLabel()} onPress={() => void exportRoutesAction("csv")} />
              </View>
              <If when={!!exportedPath()}>
                <Text class="rounded-(--radius-control) bg-secondary px-2.5 py-1 font-mono text-xs text-muted-foreground">
                  {exportedPath()}
                </Text>
              </If>
              <View class="gap-1 rounded-(--radius-control) bg-primary-soft p-2.5">
                <Text class="text-xs font-semibold text-foreground">权限提示</Text>
                <Text class="text-xs leading-relaxed text-muted-foreground">
                  当前 {report()!.admin ? "已具备管理员权限，可直接修改路由与规则。" : "不是管理员：只读查询可用，增删改路由/应用规则需要以管理员身份运行 NetRoute。"}
                </Text>
              </View>
            </Card>
          </View>

          <Card class="gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <SectionTitle title="最近操作" subtitle="路由 / 规则 / 锁定 / 网卡设置写入审计日志（audit.log），点「详情」查看完整命令与执行步骤" />
              <IconButton icon="refresh" label="刷新操作日志" variant="outline" disabled={!!busyLabel()} onPress={() => void refreshAll()} />
            </View>
            <If
              when={auditLog().length === 0}
              else={
                <View class="gap-0">
                  <View class="flex-row items-center gap-2 border-b border-border pb-1.5">
                    <Text class="w-20 shrink-0 text-xs font-semibold text-muted-foreground">时间</Text>
                    <Text class="w-40 shrink-0 text-xs font-semibold text-muted-foreground">操作</Text>
                    <Text class="flex-1 text-xs font-semibold text-muted-foreground">概要</Text>
                    <Text class="w-16 shrink-0 text-xs font-semibold text-muted-foreground">权限</Text>
                    <Text class="w-14 shrink-0 text-xs font-semibold text-muted-foreground"> </Text>
                  </View>
                  <Each of={auditLog().slice(0, 20)} key={(entry, i) => `${entry.at}-${i}`}>
                    {(entry, index) => (
                      <View class="flex-row items-center gap-2 border-b border-border/50 py-1.5">
                        <Text class="w-20 shrink-0 font-mono text-xs text-muted-foreground">
                          {entry().at.slice(11, 19)}
                        </Text>
                        <View class="w-40 shrink-0">
                          <Badge label={entry().action} tone="neutral" />
                        </View>
                        <Text class="flex-1 text-xs text-foreground">{entry().detail}</Text>
                        <View class="w-16 shrink-0">
                          <Badge label={entry().admin ? "管理员" : "普通"} tone={entry().admin ? "success" : "neutral"} />
                        </View>
                        <View class="w-14 shrink-0">
                          <Button
                            label="详情"
                            variant="ghost"
                            size="sm"
                            onPress={() => setAuditDetail(entry())}
                            testID={`audit-detail-${index()}`}
                          />
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              }
            >
              <Text class="text-sm text-muted-foreground">还没有操作记录。修改路由、规则、锁定或网卡设置后会出现在这里。</Text>
            </If>
          </Card>
        </Scroll>
      </If>

      <Dialog
        open={!!auditDetail()}
        onOpenChange={(open) => {
          if (!open) setAuditDetail(null);
        }}
        title="操作详情"
        subtitle={auditDetail() ? `${auditDetail()!.action} · ${auditDetail()!.at.slice(0, 19).replace("T", " ")}` : ""}
        widthClass="w-140"
        testID="audit-detail-dialog"
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="关闭" variant="ghost" onPress={() => setAuditDetail(null)} />
          </View>
        }
      >
        <If when={auditDetail()}>
          {(entry) => (
            <View class="gap-2">
              <View class="flex-row items-center gap-2">
                <Badge label={entry().action} tone="neutral" />
                <Badge label={entry().admin ? "管理员" : "普通"} tone={entry().admin ? "success" : "neutral"} />
                <Text class="flex-1 text-xs text-muted-foreground">{entry().detail}</Text>
              </View>
              <View class="gap-1">
                <Text class="text-xs font-semibold text-muted-foreground">完整命令</Text>
                <If
                  when={!!entry().command}
                  else={<Text class="text-xs text-muted-foreground">这条记录没有保存命令（旧版本写入的审计行）。</Text>}
                >
                  <Text class="rounded-(--radius-control) bg-secondary px-2.5 py-1 font-mono text-xs text-foreground">
                    {entry().command}
                  </Text>
                </If>
              </View>
              <View class="gap-1">
                <Text class="text-xs font-semibold text-muted-foreground">执行步骤</Text>
                <If
                  when={entry().steps && entry().steps!.length > 0}
                  else={<Text class="text-xs text-muted-foreground">没有记录具体步骤。</Text>}
                >
                  <View class="gap-1">
                    <Each of={entry().steps ?? []} key={(step, i) => `${i}-${step}`}>
                      {(step, i) => (
                        <View class="flex-row items-start gap-2 rounded-(--radius-inset) bg-secondary px-2 py-1.5">
                          <Text class="w-5 shrink-0 font-mono text-xs text-muted-foreground">{i() + 1}.</Text>
                          <Text class="flex-1 font-mono text-xs text-foreground">{step()}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            </View>
          )}
        </If>
      </Dialog>
    </View>
  );
}
