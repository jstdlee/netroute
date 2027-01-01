import { Scroll, signal, Text, View } from "nsh";
import { AlertDialog } from "nsh/base";
import { Button, IconButton } from "../ui/Button";
import { Card, SectionTitle } from "../ui/Card";
import { Badge } from "../ui/Badge";
import { Field } from "../ui/Field";
import { Select } from "../ui/Select";
import { Segmented } from "../ui/Segmented";
import { Dialog } from "../ui/Dialog";
import { Empty, Spinner } from "../ui/Empty";
import { Switch } from "../ui/Switch";
import { Icon } from "../ui/Icon";
import { PageHeader } from "../components/TopBar";
import {
  allAdapters,
  allRules,
  applyAllRules,
  applyDiff,
  busyLabel,
  clearRules,
  createRule,
  isLoading,
  refreshDomainRulesAction,
  removeRule,
  reorderRuleAction,
  ruleConflicts,
  ruleTestResult,
  runRuleTest,
  toggleRuleById,
  updateRuleAction,
} from "../store";
import { parseDestination } from "../netmask";
import type { BindRule } from "../types";

function validMatch(type: "cidr" | "domain", value: string): string | null {
  const v = value.trim();
  if (!v) return type === "cidr" ? "请输入目标网段" : "请输入域名";
  if (type === "cidr") {
    const parsed = parseDestination(v);
    return parsed.ok ? null : (parsed.error ?? "网段格式不正确");
  }
  if (!/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(v)) return "请输入有效域名，例如 api.openai.com";
  return null;
}

export function Rules() {
  const formOpen = signal(false);
  const editing = signal<BindRule | null>(null);
  const testTarget = signal("");
  const name = signal("");
  const matchType = signal<"cidr" | "domain">("domain");
  const match = signal("");
  const interfaceIndex = signal<string | null>(null);
  const nextHop = signal("");
  const metric = signal("10");
  const formError = signal<string | null>(null);

  const interfaceOptions = () =>
    allAdapters().map((adapter) => ({
      value: String(adapter.id),
      title: `${adapter.name}  #${adapter.id}  ${adapter.ipv4[0] ?? adapter.ipv6[0] ?? "无地址"}`,
    }));

  const isConflicting = (id: string) => ruleConflicts().some((c) => c.ruleIds.includes(id));

  function openCreate() {
    editing.set(null);
    name.set("");
    matchType.set("domain");
    match.set("");
    const firstUp = allAdapters().find((a) => a.status === "Up") ?? allAdapters()[0];
    interfaceIndex.set(firstUp ? String(firstUp.id) : null);
    nextHop.set("");
    metric.set("10");
    formError.set(null);
    formOpen.set(true);
  }

  function openEdit(rule: BindRule) {
    editing.set(rule);
    name.set(rule.name);
    matchType.set(rule.matchType);
    match.set(rule.match);
    interfaceIndex.set(String(rule.interfaceIndex));
    nextHop.set(rule.nextHop);
    metric.set(String(rule.metric));
    formError.set(null);
    formOpen.set(true);
  }

  async function submit() {
    const error = validMatch(matchType(), match());
    if (error) {
      formError.set(error);
      return;
    }
    if (!interfaceIndex()) {
      formError.set("请选择要绑定的网卡");
      return;
    }
    const metricNumber = Number(metric());
    if (!Number.isInteger(metricNumber) || metricNumber < 0 || metricNumber > 65535) {
      formError.set("metric 应为 0–65535 的整数");
      return;
    }
    formError.set(null);
    const normalizedMatch = matchType() === "cidr" ? parseDestination(match()).cidr : match().trim();
    const input = {
      name: name().trim(),
      matchType: matchType(),
      match: normalizedMatch,
      interfaceIndex: Number(interfaceIndex()),
      nextHop: nextHop().trim(),
      metric: metricNumber,
    };
    const current = editing();
    const ok = current ? await updateRuleAction(current.id, input) : await createRule(input);
    if (ok) formOpen.set(false);
  }

  async function confirmDelete(rule: BindRule) {
    const result = await AlertDialog.show({
      title: "删除绑定规则？",
      description:
        rule.applied.length > 0
          ? `将同时删除这条规则创建的 ${rule.applied.length} 条托管路由。`
          : `将删除规则「${rule.name}」。`,
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "delete", label: "删除", role: "destructive" },
      ],
    });
    if (result.action === "delete") await removeRule(rule.id);
  }

  async function confirmClear() {
    const result = await AlertDialog.show({
      title: "清除规则托管路由？",
      description: "只删除由绑定规则创建的托管路由，不影响系统原有路由与规则配置。",
      actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "clear", label: "清除", role: "destructive" },
      ],
    });
    if (result.action === "clear") await clearRules();
  }

  return (
    <View class="flex-1 gap-0">
      <PageHeader
        title="绑定规则"
        subtitle="按优先级顺序把目标网段或域名固定到指定出口网卡"
        actionLabel="新增规则"
        actionIcon="plus"
        onAction={openCreate}
      />

      <View class="gap-2 pb-3">
        <Text class="text-xs leading-relaxed text-muted-foreground">
          共 {allRules().length} 条规则，{allRules().filter((r) => r.enabled).length} 条已启用；列表顺序即优先级（靠前优先），应用时按顺序生成路由并记录命中。
        </Text>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <Button label="刷新域名" icon="refresh" variant="outline" disabled={!!busyLabel()} onPress={() => void refreshDomainRulesAction()} />
          <Button label="清除托管" icon="stop" variant="outline" disabled={!!busyLabel()} onPress={() => void confirmClear()} />
          <Button
            label="应用规则"
            icon="play"
            variant="primary"
            disabled={!!busyLabel()}
            loading={!!busyLabel()}
            onPress={() => void applyAllRules()}
            testID="apply-rules"
          />
        </View>
      </View>

      <If when={ruleConflicts().length > 0}>
        <View class="mb-2 gap-1 rounded-(--radius-control) border border-warning/30 bg-warning-soft px-2.5 py-1">
          <View class="flex-row items-center gap-2">
            <Icon name="alert" size="sm" tint="tint-warning" />
            <Text class="text-xs font-semibold text-warning">发现 {ruleConflicts().length} 处规则冲突（靠前规则优先）</Text>
          </View>
          <Each of={ruleConflicts().slice(0, 3)}>
            {(conflict) => (
              <Text class="text-xs text-muted-foreground">· {conflict().reason}</Text>
            )}
          </Each>
        </View>
      </If>

      <If when={applyDiff().length > 0}>
        <View class="mb-2 gap-1 rounded-(--radius-control) border border-border/50 bg-card px-2.5 py-1">
          <Text class="text-xs font-semibold text-muted-foreground">最近一次应用差异（{applyDiff().length} 条）</Text>
          <Each of={applyDiff().slice(0, 4)} key={(d, i) => `${d.ruleId}-${d.destination}-${i}`}>
            {(d) => (
              <Text class="font-mono text-xs text-muted-foreground">
                {d().action === "add" ? "＋" : d().action === "skip" ? "↷" : "↩"} {d().destination} → if#{d().interfaceIndex} · {d().reason}
              </Text>
            )}
          </Each>
        </View>
      </If>

      <If when={isLoading() && allRules().length === 0}>
        <Card class="items-center py-8">
          <Spinner label="正在读取绑定规则…" />
        </Card>
      </If>

      <If when={!(isLoading() && allRules().length === 0)}>
        <View class="flex-1 overflow-hidden">
          <Scroll class="flex-1" contentClass="gap-2 pb-3">
            <Card class="gap-2">
              <SectionTitle
                title="规则测试"
                subtitle="输入域名或 IP，查看解析结果、命中的规则以及当前实际生效的路由（只读，不需要管理员权限）"
              />
              <View class="flex-row items-end gap-2">
                <View class="flex-1">
                  <Field
                    label="目标（域名或 IP）"
                    value={testTarget()}
                    onChange={(value) => testTarget.set(value)}
                    placeholder="例如 api.openai.com 或 104.18.6.192"
                    monospace={true}
                    onSubmit={() => void runRuleTest(testTarget())}
                    testID="rule-test-target"
                  />
                </View>
                <Button
                  label="测试"
                  icon="play"
                  variant="outline"
                  disabled={!!busyLabel() || !testTarget().trim()}
                  loading={!!busyLabel()}
                  onPress={() => void runRuleTest(testTarget())}
                  testID="rule-test-run"
                />
              </View>
              <If when={ruleTestResult()}>
                {(result) => (
                  <View class="gap-2 rounded-(--radius-control) bg-secondary p-2.5">
                    <View class="flex-row flex-wrap items-center gap-2">
                      <Badge label={result().isDomain ? "域名" : "IP"} tone={result().isDomain ? "info" : "primary"} />
                      <Text class="font-mono text-sm font-semibold text-foreground">{result().target}</Text>
                      <If when={!result().matched}>
                        <Badge label="没有规则命中" tone="neutral" />
                      </If>
                      <If when={!!result().matched && result().effective}>
                        <Badge label="已生效" tone="success" />
                      </If>
                      <If when={!!result().matched && !result().effective}>
                        <Badge label="规则命中但尚未应用（点「应用规则」）" tone="warning" />
                      </If>
                    </View>
                    <If when={result().resolvedIps.length > 0} else={<Text class="text-xs text-muted-foreground">未解析到任何 IP。</Text>}>
                      <Each of={result().ipRoutes} key={(route) => route.ip}>
                        {(route) => (
                          <View class="flex-row flex-wrap items-center gap-2 rounded-(--radius-inset) bg-card px-2 py-1.5">
                            <Text class="w-40 shrink-0 font-mono text-xs text-foreground">{route().ip}</Text>
                            <Text class="w-16 shrink-0 text-xs text-muted-foreground">
                              {route().ttl > 0 ? `TTL ${route().ttl}s` : "TTL —"}
                            </Text>
                            <If when={!!route().destination} else={<Text class="text-xs text-destructive">当前没有匹配的路由</Text>}>
                              <Text class="text-xs text-muted-foreground">网卡</Text>
                              <Text class="text-xs font-medium text-foreground">
                                {route().interfaceAlias || `#${route().interfaceIndex}`} (#{route().interfaceIndex})
                              </Text>
                              <Text class="text-xs text-muted-foreground">下一跳</Text>
                              <Text class="font-mono text-xs text-foreground">{route().nextHop}</Text>
                              <Text class="text-xs text-muted-foreground">前缀</Text>
                              <Text class="font-mono text-xs text-foreground">{route().destination}</Text>
                            </If>
                          </View>
                        )}
                      </Each>
                    </If>
                    <If when={result().matched}>
                      {(matched) => (
                        <Text class="text-xs text-muted-foreground">
                          命中规则 #{matched().priority}「{matched().name}」（{matched().matchType === "cidr" ? "网段" : "域名"}{" "}
                          {matched().match} → {matched().interfaceAlias || `#${matched().interfaceIndex}`}），共 {result().matches.length} 条规则匹配。
                        </Text>
                      )}
                    </If>
                  </View>
                )}
              </If>
            </Card>
            <If
              when={allRules().length === 0}
              else={
                <Each of={allRules()} key={(rule) => rule.id}>
                  {(rule, index) => (
                    <Card class="gap-2">
                      <View class="flex-row items-start justify-between gap-2">
                        <View class="flex-row flex-1 items-center gap-2">
                          <View class="h-7 w-8 shrink-0 items-center justify-center rounded-(--radius-inset) bg-primary-soft">
                            <Text class="text-xs font-semibold tabular-nums text-primary">#{index() + 1}</Text>
                          </View>
                          <Switch
                            checked={rule().enabled}
                            onChange={() => void toggleRuleById(rule().id)}
                            label={`启用规则 ${rule().name}`}
                          />
                          <View class="flex-1 gap-1">
                            <View class="flex-row flex-wrap items-center gap-2">
                              <Text class="text-base font-semibold tracking-tight text-foreground">{rule().name}</Text>
                              <Badge
                                label={rule().matchType === "cidr" ? "网段" : "域名"}
                                tone={rule().matchType === "cidr" ? "primary" : "info"}
                              />
                              <Badge label={rule().enabled ? "已启用" : "已停用"} tone={rule().enabled ? "success" : "neutral"} />
                              <If when={isConflicting(rule().id)}>
                                <Badge label="冲突" tone="warning" />
                              </If>
                              <If when={rule().hits > 0}>
                                <Badge label={`命中 ${rule().hits}`} tone="neutral" />
                              </If>
                              <If when={rule().applied.length > 0}>
                                <Badge label={`已应用 ${rule().applied.length}`} tone="success" />
                              </If>
                            </View>
                            <View class="flex-row items-center gap-2">
                              <Text class="font-mono text-sm text-foreground">{rule().match}</Text>
                              <Text class="text-xs text-muted-foreground">→</Text>
                              <Text class="text-sm text-foreground">
                                {allAdapters().find((a) => a.guid === rule().interfaceGuid)?.name ??
                                  allAdapters().find((a) => a.id === rule().interfaceIndex)?.name ??
                                  rule().interfaceAlias ??
                                  `if${rule().interfaceIndex}`}
                                <Text class="text-xs text-muted-foreground"> (#{rule().interfaceIndex})</Text>
                              </Text>
                            </View>
                          </View>
                        </View>
                        <View class="flex-row items-center gap-1">
                          <IconButton
                            icon="edit"
                            label={`编辑规则 ${rule().name}`}
                            variant="outline"
                            size="sm"
                            onPress={() => openEdit(rule())}
                          />
                          <IconButton
                            icon="chevronUp"
                            label={`上移规则 ${rule().name}`}
                            variant="outline"
                            disabled={index() === 0}
                            onPress={() => void reorderRuleAction(rule().id, "up")}
                          />
                          <IconButton
                            icon="chevronDown"
                            label={`下移规则 ${rule().name}`}
                            variant="outline"
                            disabled={index() === allRules().length - 1}
                            onPress={() => void reorderRuleAction(rule().id, "down")}
                          />
                          <IconButton
                            icon="trash"
                            label={`删除规则 ${rule().name}`}
                            variant="danger"
                            size="sm"
                            onPress={() => void confirmDelete(rule())}
                          />
                        </View>
                      </View>
                      <View class="flex-row items-center gap-6 border-t border-border pt-3">
                        <View class="w-44 shrink-0 gap-0.5">
                          <Text class="text-xs text-muted-foreground">下一跳</Text>
                          <Text class="font-mono text-xs text-foreground">
                            {rule().nextHop || "自动使用网卡网关"}
                          </Text>
                        </View>
                        <View class="w-14 shrink-0 gap-0.5">
                          <Text class="text-xs text-muted-foreground">metric</Text>
                          <Text class="font-mono text-xs text-foreground">{rule().metric}</Text>
                        </View>
                        <View class="w-32 shrink-0 gap-0.5">
                          <Text class="text-xs text-muted-foreground">TTL / 最近解析</Text>
                          <Text class="font-mono text-xs text-foreground">
                            {rule().matchType === "domain"
                              ? rule().resolvedIps.length > 0
                                ? `${rule().lastTtl > 0 ? `${rule().lastTtl}s` : "TTL —"} · ${rule().resolvedIps.length} IP`
                                : "未解析"
                              : "—"}
                          </Text>
                          <If when={!!rule().lastResolvedAt}>
                            <Text class="font-mono text-xs text-muted-foreground">
                              {rule().lastResolvedAt.slice(0, 19).replace("T", " ")}
                            </Text>
                          </If>
                        </View>
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="text-xs text-muted-foreground">
                            {rule().matchType === "domain" ? "已解析 IP" : "说明"}
                          </Text>
                          <If
                            when={rule().matchType === "domain" && rule().resolvedIps.length > 0}
                            else={
                              <Text class="text-xs text-muted-foreground">
                                {rule().matchType === "domain"
                                  ? "尚未解析，点「应用规则」或「刷新域名」后显示 A/AAAA 记录"
                                  : "按该网段直接添加指向所选网卡的路由；优先级越高 metric 越低"}
                              </Text>
                            }
                          >
                            <View class="flex-row flex-wrap items-center gap-1.5">
                              <Each of={rule().resolvedIps} key={(ip) => ip}>
                                {(ip) => (
                                  <Text class="rounded-(--radius-inset) bg-secondary px-1.5 py-0.5 font-mono text-xs text-foreground">
                                    {ip()}
                                  </Text>
                                )}
                              </Each>
                            </View>
                          </If>
                        </View>
                      </View>
                    </Card>
                  )}
                </Each>
              }
            >
              <Empty icon="shield" title="还没有绑定规则" description="新建一条规则，把指定网段或域名固定到某张网卡。">
                <Button label="新增规则" icon="plus" onPress={openCreate} />
              </Empty>
            </If>
          </Scroll>
        </View>
      </If>

      <Dialog
        open={formOpen()}
        onOpenChange={(open) => formOpen.set(open)}
        title={editing() ? "编辑绑定规则" : "新增绑定规则"}
        subtitle={
          editing()
            ? "修改后该规则已下发的托管路由会被清除，需要重新点「应用规则」"
            : "把匹配的流量固定到指定出口网卡；新规则追加到列表末尾"
        }
        testID="rule-dialog"
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="取消" variant="ghost" onPress={() => formOpen.set(false)} />
            <Button
              label={editing() ? "保存修改" : "保存规则"}
              icon="check"
              disabled={!!busyLabel()}
              loading={!!busyLabel()}
              onPress={() => void submit()}
              testID="rule-save"
            />
          </View>
        }
      >
        <View class="gap-2.5">
          <Field
            label="规则名称"
            value={name()}
            onChange={(value) => name.set(value)}
            placeholder="例如：OpenAI 走 Tailscale"
            testID="rule-name"
          />
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">匹配类型</Text>
            <Segmented
              label="匹配类型"
              value={matchType()}
              onChange={(value) => matchType.set(value as "cidr" | "domain")}
              options={[
                { value: "domain", label: "域名" },
                { value: "cidr", label: "网段（CIDR）" },
              ]}
              stretch={true}
            />
          </View>
          <Field
            label={matchType() === "cidr" ? "目标网段（CIDR）" : "域名"}
            value={match()}
            onChange={(value) => match.set(value)}
            placeholder={matchType() === "cidr" ? "10.20.0.0/16 或 10.20.0.0 255.255.0.0" : "例如 api.openai.com"}
            monospace={true}
            help={matchType() === "cidr" ? "支持前缀长度或点分掩码（/255.255.0.0、空格写法）" : "应用时解析域名并添加 /32 或 /128 主机路由"}
            testID="rule-match"
          />
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">绑定网卡</Text>
            <Select
              label="绑定网卡"
              value={interfaceIndex()}
              items={interfaceOptions()}
              onChange={(value) => interfaceIndex.set(value)}
              placeholder="选择网卡"
              testID="rule-interface"
            />
          </View>
          <Field
            label="下一跳（可选）"
            value={nextHop()}
            onChange={(value) => nextHop.set(value)}
            placeholder="留空则自动使用所选网卡的默认网关"
            monospace={true}
            testID="rule-nexthop"
          />
          <Field
            label="路由跃点数（metric）"
            value={metric()}
            onChange={(value) => metric.set(value.replace(/[^0-9]/g, ""))}
            placeholder="10"
            help="越小越优先；应用时实际 metric = 规则 metric + 优先级序号。"
            monospace={true}
            testID="rule-metric"
          />
          <If when={!!formError()}>
            <Text class="rounded-(--radius-control) bg-destructive-soft px-2.5 py-1 text-xs text-destructive" role="alert">
              {formError()}
            </Text>
          </If>
        </View>
      </Dialog>
    </View>
  );
}
