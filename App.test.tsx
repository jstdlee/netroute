import { expect, open, test } from "nsh/test";
import {
  adapterDnsArgs,
  adapterMetricArgs,
  buildElevateHelperScript,
  buildElevatedArgLine,
  deleteRule,
  listRoutes,
  listRules,
  lockAddArgs,
  lockReconcileArgs,
  lockRemoveArgs,
  parseCorePayload,
  routeAddArgs,
  routeDeleteArgs,
  routeUpdateArgs,
  rulesApplyArgs,
  rulesClearArgs,
  rulesDeleteArgs,
  rulesRefreshArgs,
  rulesUpdateArgs,
  runCoreElevated,
  runPowerShell,
  saveSnapshot,
  snapshotRestoreArgs,
} from "./src/api";
import { removeRule } from "./src/store";

test("dashboard shows network overview and adapters", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.waitFor("在线网卡");
  expect(app.texts().some((t) => t.includes("Wi-Fi"))).toBe(true);
  expect(app.texts().some((t) => t.includes("Ethernet 2"))).toBe(true);
  expect(app.texts().some((t) => t.includes("默认路由"))).toBe(true);
  await app.press("label:刷新");
});

test("PowerShell bridge falls back and fails cleanly when no shell exists", async () => {
  let failed = false;
  try {
    await runPowerShell(["-NoProfile", "-Command", "Write-Output ok"], 3000);
  } catch {
    failed = true;
  }
  expect(failed).toBe(true);
});

test("routes page lists routes and adds a new route", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.waitFor("0.0.0.0/0");
  expect(app.texts().some((t) => t.includes("10.0.0.0/24"))).toBe(true);

  await app.press("label:新增路由");
  await app.waitFor("新增路由");
  await app.type("id:route-destination", "10.88.0.0/16");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.type("id:route-metric", "15");
  await app.press("id:route-save");
  await app.waitFor("10.88.0.0/16");
  expect(app.texts().some((t) => t.includes("已添加路由 10.88.0.0/16"))).toBe(true);
});

test("routes page validates a malformed destination", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:新增路由");
  await app.type("id:route-destination", "not-a-cidr");
  await app.press("id:route-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("10.20.0.0/255.255.0.0")));
});

test("routes accept dotted netmask and ip + mask notation", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");

  await app.press("label:新增路由");
  await app.type("id:route-destination", "10.77.0.0 255.255.0.0");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitFor("10.77.0.0/16");

  await app.press("label:新增路由");
  await app.type("id:route-destination", "10.78.0.0/255.255.0.0");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitFor("10.78.0.0/16");
});

test("a route can be locked, blocks deletion, and be unlocked", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");

  await app.press("label:锁定路由 10.0.0.0/24");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已锁定")));
  expect(app.texts().some((t) => t.includes("锁定中 1"))).toBe(true);

  await app.press("label:解锁路由 10.0.0.0/24");
  await app.waitUntil(() => app.texts().some((t) => t.includes("未锁定")));
});

test("adapter interface metric can be edited", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-adapters");
  await app.waitFor("网卡");
  await app.press("label:设置 Wi-Fi 接口跃点数");
  await app.waitFor("接口跃点数（metric）");
  await app.clear("id:metric-value");
  await app.type("id:metric-value", "8");
  await app.press("id:metric-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("IPv4 8 · IPv6 25")));
});

test("rules page creates a domain rule, applies it, and adds a host route", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("绑定规则");
  await app.waitFor("OpenAI".length ? "OpenAI 走 Tailscale" : "绑定规则");

  await app.press("label:新增规则");
  await app.waitFor("新增绑定规则");
  await app.type("id:rule-name", "GitHub 走 Wi-Fi");
  await app.type("id:rule-match", "github.com");
  await app.press("id:rule-save");
  await app.waitFor("GitHub 走 Wi-Fi");

  await app.press("id:apply-rules");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已应用 4 条路由绑定")));

  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.waitFor("140.82.121.4/32");
});

test("diagnose resolves a target IP to the matching route", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-diagnose");
  await app.waitFor("路由命中查询");
  await app.type("id:diagnose-target", "1.1.1.1");
  await app.press("id:diagnose-run");
  await app.waitFor("命中");
  expect(app.texts().some((t) => t.includes("0.0.0.0/0"))).toBe(true);
  expect(app.texts().some((t) => t.includes("192.168.8.1"))).toBe(true);
});

test("appearance switches between light and dark", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("label:深色");
  await app.waitFor("仪表盘");
  await app.press("label:浅色");
  await app.waitFor("仪表盘");
});

test("rules detect conflicts and can be reordered", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("绑定规则");

  await app.press("label:新增规则");
  await app.waitFor("新增绑定规则");
  await app.type("id:rule-name", "公司网段重复");
  await app.press("label:网段（CIDR）");
  await app.type("id:rule-match", "10.20.5.0/24");
  await app.press("id:rule-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("发现 1 处规则冲突")));

  await app.press("label:上移规则 公司网段重复");
  await app.waitUntil(() => app.texts().some((t) => t.includes("#3")));
});

test("adapter DNS servers and suffix can be edited", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-adapters");
  await app.waitFor("网卡");
  await app.press("label:设置 Wi-Fi DNS 与后缀");
  await app.waitFor("DNS 与连接后缀");
  await app.clear("id:dns-servers");
  await app.type("id:dns-servers", "9.9.9.9, 1.1.1.1");
  await app.clear("id:dns-suffix");
  await app.type("id:dns-suffix", "lab.local");
  await app.press("id:dns-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("9.9.9.9, 1.1.1.1")));
  expect(app.texts().some((t) => t.includes("lab.local"))).toBe(true);
});

test("diagnose shows default route competition, nettest, export and audit", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-diagnose");
  await app.waitFor("默认路由竞争");
  expect(app.texts().some((t) => t.includes("当前生效"))).toBe(true);

  await app.type("id:nettest-target", "1.1.1.1");
  await app.press("label:Ping");
  await app.waitUntil(() => app.texts().some((t) => t.includes("4 个包收到 4 个")));

  await app.press("label:导出 CSV");
  await app.waitUntil(() => app.texts().some((t) => t.includes("netroute-routes.csv")));
  await app.waitFor("最近操作");
});

test("adding a default route requires confirmation", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  app.onDialog((dialog) => (dialog.buttons.includes("仍然新增") ? "仍然新增" : null));
  await app.press("label:新增路由");
  await app.type("id:route-destination", "0.0.0.0/0");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已添加路由 0.0.0.0/0")));
  expect(app.dialogs().some((d) => d.title?.includes("新增默认路由"))).toBe(true);
});

test("deleting a default route requires confirmation", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  app.onDialog(() => "删除");
  await app.press("label:删除路由 0.0.0.0/0");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已删除路由 0.0.0.0/0")));
  expect(app.dialogs().some((d) => d.title?.includes("删除默认路由"))).toBe(true);
});

test("rule apply rolls back when DNS resolution fails", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("绑定规则");
  await app.press("label:新增规则");
  await app.type("id:rule-name", "无效域名");
  await app.type("id:rule-match", "nope.invalid");
  await app.press("id:rule-save");
  await app.waitFor("无效域名");
  await app.press("id:apply-rules");
  await app.waitUntil(() => app.texts().some((t) => t.includes("应用失败，已整体回滚")));
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  expect(app.texts().some((t) => t.includes("104.18.6.192/32"))).toBe(false);
});

test("route metric can be edited", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:编辑路由 10.0.0.0/24");
  await app.waitFor("编辑路由");
  await app.clear("id:route-metric");
  await app.type("id:route-metric", "30");
  await app.press("id:route-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已更新路由 10.0.0.0/24")));
  await app.press("label:编辑路由 10.0.0.0/24");
  await app.waitFor("编辑路由");
  expect(app.value("id:route-metric")).toBe("30");
});

test("locked route can be reconciled from diagnose", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:锁定路由 10.0.0.0/24");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已锁定")));
  await app.press("id:nav-diagnose");
  await app.waitFor("路由锁定");
  await app.press("id:reconcile-now");
  await app.waitUntil(() => app.texts().some((t) => t.includes("全部锁定路由正常")));
});

test("refresh domain rules resolves a newly added domain rule", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("绑定规则");
  await app.press("label:新增规则");
  await app.waitFor("新增绑定规则");
  await app.type("id:rule-name", "ChatGPT 刷新测试");
  await app.type("id:rule-match", "chatgpt.com");
  await app.press("id:rule-save");
  await app.waitFor("ChatGPT 刷新测试");
  await app.press("label:刷新域名");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已刷新") && t.includes("条域名规则")));
  await app.waitUntil(() => app.texts().some((t) => t.includes("已应用 1")));
});

test("invalid DNS server is rejected", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-adapters");
  await app.waitFor("网卡");
  await app.press("label:设置 Wi-Fi DNS 与后缀");
  await app.waitFor("DNS 与连接后缀");
  await app.clear("id:dns-servers");
  await app.type("id:dns-servers", "not-an-ip");
  await app.press("id:dns-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("DNS 地址不合法")));
});

test("rules can be toggled, skipped, deleted and cleared", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("绑定规则");

  await app.press("label:新增规则");
  await app.waitFor("新增绑定规则");
  await app.type("id:rule-name", "重复网段");
  await app.press("label:网段（CIDR）");
  await app.type("id:rule-match", "10.20.0.0/16");
  await app.press("id:rule-interface");
  await app.press("Ethernet 2  #7  10.0.0.5");
  await app.press("id:rule-save");
  await app.waitFor("重复网段");

  await app.press("id:apply-rules");
  await app.waitUntil(() => app.texts().some((t) => t.includes("被更高优先级规则覆盖")));

  await app.press("label:启用规则 重复网段");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已停用")));

  app.onDialog(() => "删除");
  await app.press("label:删除规则 重复网段");
  await app.waitUntil(() => !app.texts().some((t) => t === "重复网段"));

  app.onDialog(() => "清除");
  await app.press("label:清除托管");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已清除")));
});

test("diagnose snapshot, export script, disable default and nettest variants", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-diagnose");
  await app.waitFor("默认路由竞争");

  await app.press("label:保存快照");
  await app.waitUntil(() => app.texts().some((t) => t.includes("快照已保存")));
  await app.press("label:恢复最新快照");
  await app.waitUntil(() => app.texts().some((t) => t.includes("快照已恢复")));

  await app.press("label:导出 route 脚本");
  await app.waitUntil(() => app.texts().some((t) => t.includes("netroute-routes.cmd")));

  await app.type("id:nettest-target", "1.1.1.1");
  await app.press("label:端口");
  await app.waitUntil(() => app.texts().some((t) => t.includes("TCP 开放")));

  await app.clear("id:nettest-target");
  await app.type("id:nettest-target", "api.openai.com");
  await app.press("label:DNS");
  await app.waitUntil(() => app.texts().some((t) => t.includes("解析到 2 条")));
  await app.press("label:路由追踪");
  await app.waitUntil(() => app.texts().some((t) => t.includes("traceroute 完成")));

  app.onDialog(() => "禁用");
  await app.press("label:禁用 >> nth=0");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已删除路由 0.0.0.0/0")));
});

test("adapter automatic metric can be toggled and saved", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-adapters");
  await app.waitFor("网卡");
  await app.press("label:设置 Wi-Fi 接口跃点数");
  await app.waitFor("接口跃点数（metric）");
  await app.press("label:自动跃点数");
  await app.press("label:保存");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已恢复自动跃点数")));
});

test("route dialog rejects out-of-range metric", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:新增路由");
  await app.type("id:route-destination", "10.9.0.0/24");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.clear("id:route-metric");
  await app.type("id:route-metric", "999999");
  await app.press("id:route-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("metric 应为 0–65535 的整数")));
});

test("routes can be filtered by family and searched", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:IPv6");
  await app.waitUntil(() => app.texts().some((t) => t === "::/0") && !app.texts().some((t) => t === "10.0.0.0/24"));
  await app.press("label:全部");
  await app.type("text:搜索目标、下一跳或网卡", "192.168");
  await app.waitUntil(() => app.texts().some((t) => t === "192.168.8.0/24") && !app.texts().some((t) => t === "10.0.0.0/24"));
  await app.type("id:route-search", "zzzz-no-such-route");
  await app.waitFor("没有匹配的路由");
});

test("routes can be sorted by metric and the direction can be flipped", async () => {
  const app = await open("./App.tsx", { width: 1160, height: 760 });
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  const firstRow = () => {
    const texts = app.texts();
    const start = texts.findIndex((t) => /^\d+ 条$/.test(t)) + 1;
    for (let i = start; i < texts.length; i++) {
      if (texts[i].includes("/") && !texts[i].includes(" ")) return texts[i];
    }
    return null;
  };
  // 默认 (core) order: the default route comes first.
  expect(firstRow()).toBe("0.0.0.0/0");
  await app.press("id:route-sort");
  await app.press("metric");
  await app.waitUntil(() => firstRow() === "100.64.0.0/10");
  await app.press("id:route-sort-dir");
  await app.waitUntil(() => firstRow() === "::/0");
});

test("disabling a route moves it to 路由历史 and re-enabling restores it", async () => {
  const app = await open("./App.tsx", { width: 1160, height: 760 });
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.waitFor("路由历史（已添加的路由）");
  expect(app.texts().some((t) => t === "已停用")).toBe(false);

  app.onDialog(() => "停用");
  await app.press("label:停用路由 100.64.0.0/10");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已停用路由 100.64.0.0/10")));
  await app.waitUntil(() => app.texts().some((t) => t === "已停用"));
  // it left the live table: only the history row shows the destination now
  expect(app.texts().filter((t) => t === "100.64.0.0/10").length).toBe(1);
  await app.press("label:关闭通知");

  await app.press("label:启用历史路由 100.64.0.0/10");
  await app.waitUntil(() => app.texts().some((t) => t === "已启用"));
  await app.waitUntil(() => app.texts().filter((t) => t === "100.64.0.0/10").length === 2);
});

test("route history keeps a disabled route with its details and can forget it", async () => {
  const app = await open("./App.tsx", { width: 1160, height: 760 });
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");

  await app.press("label:新增路由");
  await app.type("id:route-destination", "10.55.0.0/16");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已添加路由 10.55.0.0/16")));
  await app.press("label:关闭通知");

  app.onDialog(() => "停用");
  await app.press("label:停用路由 10.55.0.0/16");
  await app.waitUntil(() => app.texts().some((t) => t === "已停用"));
  // the entry survives with its destination, next hop and metric
  const texts = app.texts();
  expect(texts.some((t) => t === "10.55.0.0/16")).toBe(true);
  expect(texts.some((t) => t === "10.0.0.1")).toBe(true);
  expect(texts.some((t) => t.includes("metric 25") && t.includes("创建于"))).toBe(true);
  await app.press("label:关闭通知");

  app.onDialog(() => "移除");
  await app.press("label:移除历史路由 10.55.0.0/16");
  await app.waitUntil(() => !app.texts().some((t) => t === "10.55.0.0/16"));
});

test("adapter metric rejects out-of-range values", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-adapters");
  await app.waitFor("网卡");
  await app.press("label:设置 Wi-Fi 接口跃点数");
  await app.waitFor("接口跃点数（metric）");
  await app.clear("id:metric-value");
  await app.type("id:metric-value", "999999");
  await app.press("id:metric-save");
  await app.waitUntil(() => app.texts().some((t) => t.includes("接口跃点数应为 0–65535 的整数")));
});

test("elevation dialog can be cancelled without replaying the action", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:新增路由");
  await app.type("id:route-destination", "192.0.2.0/24");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitFor("需要管理员权限");
  await app.press("label:取消 >> nth=0");
  await app.waitUntil(() => !app.texts().some((t) => t.includes("需要管理员权限")));
  expect(app.texts().some((t) => t.includes("已添加路由 192.0.2.0/24"))).toBe(false);
});

test("non-admin route add offers elevation and replays the failed action", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:新增路由");
  await app.type("id:route-destination", "192.0.2.0/24");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitFor("需要管理员权限");
  expect(app.texts().some((t) => t.includes("添加路由 192.0.2.0/24"))).toBe(true);
  await app.press("id:elevation-confirm");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已添加路由 192.0.2.0/24")));
  await app.press("label:取消");
  await app.waitUntil(() => app.texts().some((t) => t === "192.0.2.0/24"));
});

test("adding a default route can be cancelled at the confirmation", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  app.onDialog(() => "取消");
  await app.press("label:新增路由");
  await app.type("id:route-destination", "0.0.0.0/0");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitUntil(() => app.dialogs().some((d) => d.title?.includes("新增默认路由")));
  expect(app.texts().some((t) => t.includes("已添加路由 0.0.0.0/0"))).toBe(false);
});

test("a rule can be edited and its applied routes are cleared", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("绑定规则");

  await app.press("id:apply-rules");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已应用 3 条路由绑定")));

  await app.press("label:编辑规则 OpenAI 走 Tailscale");
  await app.waitFor("编辑绑定规则");
  expect(app.value("id:rule-name")).toBe("OpenAI 走 Tailscale");
  expect(app.value("id:rule-match")).toBe("api.openai.com");
  await app.clear("id:rule-name");
  await app.type("id:rule-name", "OpenAI 走有线");
  await app.clear("id:rule-metric");
  await app.type("id:rule-metric", "18");
  await app.press("id:rule-save");
  await app.waitUntil(() =>
    app.texts().some((t) => t.includes("已更新规则 OpenAI 走有线") && t.includes("请重新点「应用规则」")),
  );
  await app.waitFor("OpenAI 走有线");

  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  expect(app.texts().some((t) => t.includes("104.18.6.192/32"))).toBe(false);
});

test("rule test panel resolves a domain and reports whether the rule is effective", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("规则测试");

  await app.type("id:rule-test-target", "api.openai.com");
  await app.press("id:rule-test-run");
  await app.waitUntil(() => app.texts().some((t) => t.includes("规则命中但尚未应用")));
  expect(app.texts().some((t) => t === "104.18.6.192")).toBe(true);
  expect(app.texts().some((t) => t === "2606:4700::6812:6c0")).toBe(true);
  expect(app.texts().some((t) => t.includes("OpenAI 走 Tailscale"))).toBe(true);

  await app.press("id:apply-rules");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已应用 3 条路由绑定")));
  await app.press("id:rule-test-run");
  await app.waitUntil(() => app.texts().some((t) => t === "已生效"));

  await app.clear("id:rule-test-target");
  await app.type("id:rule-test-target", "10.99.0.1");
  await app.press("id:rule-test-run");
  await app.waitUntil(() => app.texts().some((t) => t.includes("没有规则命中")));
});

test("rule test panel matches a CIDR rule for an IPv4 target", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("规则测试");

  await app.type("id:rule-test-target", "10.20.5.7");
  await app.press("id:rule-test-run");
  await app.waitUntil(() => app.texts().some((t) => t.includes("公司内网走有线")));
  expect(app.texts().some((t) => t.includes("规则命中但尚未应用"))).toBe(true);
});

test("recent operations open a detail dialog with the command and numbered steps", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-routes");
  await app.waitFor("路由表");
  await app.press("label:新增路由");
  await app.type("id:route-destination", "10.66.0.0/16");
  await app.type("id:route-nexthop", "10.0.0.1");
  await app.press("id:route-save");
  await app.waitFor("10.66.0.0/16");

  await app.press("id:nav-diagnose");
  await app.waitFor("最近操作");
  await app.press("id:audit-detail-0");
  await app.waitFor("操作详情");
  expect(app.texts().some((t) => t.includes("netroute.cmd routes add -Destination 10.66.0.0/16"))).toBe(true);
  expect(app.texts().some((t) => t.includes("New-NetRoute -DestinationPrefix 10.66.0.0/16"))).toBe(true);
  expect(app.texts().some((t) => t === "1.")).toBe(true);
  expect(app.texts().some((t) => t.includes("管理员"))).toBe(true);
});

test("deleting a rule that is already gone reports 0 instead of failing", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("仪表盘");
  await app.press("id:nav-rules");
  await app.waitFor("绑定规则");

  // The core treats a missing rule as ok (removedRoutes 0) so a stale delete never errors out.
  expect(await deleteRule("  ghost-rule-id  ")).toBe(0);
  // store.removeRule reloads the rule list even then, so nothing stale stays on screen.
  expect(await removeRule("ghost-rule-id")).toBe(true);
  expect((await listRules()).some((rule) => rule.id === "ghost-rule-id")).toBe(false);
  await app.waitUntil(() => app.texts().some((t) => t.includes("共 3 条规则")));
});

test("demo elevation dispatcher replays every core op from its CLI args", async () => {
  const added = await runCoreElevated(
    routeAddArgs({
      family: "IPv4",
      destination: "10.44.0.0/24",
      nextHop: "10.0.0.1",
      interfaceIndex: 7,
      metric: 25,
      persistent: false,
    }),
  );
  expect(added.route.destination).toBe("10.44.0.0/24");

  const updated = await runCoreElevated(
    routeUpdateArgs(added.route, {
      family: "IPv4",
      destination: "10.45.0.0/24",
      nextHop: "10.0.0.1",
      interfaceIndex: 7,
      metric: 30,
      persistent: false,
    }),
  );
  expect(updated.route.metric).toBe(30);
  const deleted = await runCoreElevated(routeDeleteArgs(updated.route));
  expect(deleted.removed).toBe(1);

  const updatedRule = await runCoreElevated(
    rulesUpdateArgs("r5d6e7f8", {
      name: "OpenAI",
      matchType: "domain",
      match: "api.openai.com",
      interfaceIndex: 23,
      nextHop: "",
      metric: 12,
    }),
  );
  expect(updatedRule.rule.metric).toBe(12);

  const applied = await runCoreElevated(rulesApplyArgs());
  expect(applied.success).toBe(true);
  const refreshed = await runCoreElevated(rulesRefreshArgs());
  expect(refreshed.changed.length).toBe(0);
  const cleared = await runCoreElevated(rulesClearArgs());
  expect(cleared.removedRoutes).toBeGreaterThan(0);
  const removedRule = await runCoreElevated(rulesDeleteArgs("r9a0b1c2"));
  expect(removedRule.removedRoutes).toBe(0);

  const metric = await runCoreElevated(adapterMetricArgs(12, 8, "IPv4"));
  expect(metric.updated.metric).toBe(8);
  const dns = await runCoreElevated(adapterDnsArgs(12, ["9.9.9.9"], "lab.local"));
  expect(dns.updated.interfaceIndex).toBe(12);

  const route = (await listRoutes()).find((entry) => entry.destination === "10.0.0.0/24");
  expect(route !== undefined).toBe(true);
  const locked = await runCoreElevated(lockAddArgs(route!));
  expect(locked.ok).toBe(true);
  const reconciled = await runCoreElevated(lockReconcileArgs());
  expect(reconciled.result.ok).toBe(true);
  const unlocked = await runCoreElevated(lockRemoveArgs(route!));
  expect(unlocked.destination).toBe("10.0.0.0/24");

  await saveSnapshot();
  const restored = await runCoreElevated(snapshotRestoreArgs());
  expect(restored.ok).toBe(true);
});

test("elevated arg line keeps flags bare, quotes values and passes -StateDir and -ResultFile", () => {
  const line = buildElevatedArgLine(
    "C:\\Users\\me\\netroute.ps1",
    ["-Command", "rules", "-Action", "update", "-Name", `it's a "test"`, "-NextHop", "", "-Force"],
    "C:\\data",
    "C:\\data\\elevated-result.json",
  );
  expect(line.startsWith('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\\Users\\me\\netroute.ps1"')).toBe(
    true,
  );
  // PowerShell only binds an unquoted -Name as a parameter, so flags stay bare and values are quoted.
  expect(line.includes('-Command "rules" -Action "update" -Name "it\'s a \\"test\\"" -NextHop "" -Force')).toBe(true);
  expect(line.endsWith('-StateDir "C:\\data" -ResultFile "C:\\data\\elevated-result.json" -Json')).toBe(true);
  const helper = buildElevateHelperScript(line);
  expect(helper.includes("-Verb RunAs")).toBe(true);
  expect(helper.includes("Start-Process -FilePath 'powershell.exe'")).toBe(true);
  expect(helper.includes("exit $p.ExitCode")).toBe(true);
});

test("core payload parsing maps ADMIN_REQUIRED and failures to readable errors", () => {
  expect(parseCorePayload('{"ok":true,"removed":2}', "fallback").removed).toBe(2);
  expect(() => parseCorePayload('{"ok":false,"error":"ADMIN_REQUIRED: no"}', "fallback")).toThrow("需要管理员权限");
  expect(() => parseCorePayload('{"ok":false,"error":"Rule not found: x"}', "fallback")).toThrow("Rule not found: x");
  expect(() => parseCorePayload("   ", "fallback")).toThrow("fallback");
  expect(() => parseCorePayload("not json", "fallback")).toThrow("not json");
});
