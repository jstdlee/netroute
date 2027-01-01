export type Family = "IPv4" | "IPv6";

export type AdapterKind = "wifi" | "ethernet" | "vpn" | "virtual" | "other";

export interface Adapter {
  id: number;
  guid: string;
  name: string;
  description: string;
  mac: string;
  status: string;
  linkSpeed: string;
  kind: AdapterKind;
  virtual: boolean;
  ipv4: string[];
  ipv6: string[];
  gateway4: string | null;
  gateway6: string | null;
  dns: string[];
  suffix: string;
  metric: number;
  metric6: number;
}

export interface RouteEntry {
  id: string;
  family: Family;
  destination: string;
  nextHop: string;
  interfaceIndex: number;
  interfaceAlias: string;
  interfaceGuid: string;
  metric: number;
  protocol: string;
  persistent: boolean;
  managed: boolean;
  locked: boolean;
}

/** A route NetRoute created: kept in state so it can be disabled and re-enabled at any time. */
export interface RouteHistoryEntry {
  id: string;
  family: Family;
  destination: string;
  nextHop: string;
  interfaceIndex: number;
  interfaceAlias: string;
  interfaceGuid: string;
  metric: number;
  persistent: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LockedRoute {
  key: string;
  destination: string;
  nextHop: string;
  interfaceIndex: number;
  metric: number;
  persistent: boolean;
  family: Family;
  lockedAt: string;
  lastResult: string;
  lastError: string;
  lastCheckedAt: string;
}

export interface LockStatus {
  at: string;
  ok: boolean;
  lockedCount: number;
  relocked: number;
  errors: number;
  message: string;
}

export interface LockReconcileResult {
  ok: boolean;
  relocked: { key: string; destination: string; interfaceIndex: number; nextHop: string; metric: number; reason: string }[];
  errors: { key: string; destination: string; interfaceIndex: number; nextHop: string; message: string }[];
  lockedCount: number;
  at: string;
  message: string;
}

export type LockWatchEvent =
  | { type: "started"; locked: number; interval: number; at: string }
  | { type: "stopped"; reason: string; at: string }
  | { type: "relocked"; destination: string; interfaceIndex: number; nextHop: string; metric: number; reason: string; message: string; at: string }
  | { type: "error"; key: string; destination: string; interfaceIndex: number; nextHop: string; message: string; at: string }
  | { type: "recovered"; key: string; message: string; at: string }
  | { type: "heartbeat"; ok: boolean; locked: number; errors: number; at: string };

export interface BindRule {
  id: string;
  name: string;
  matchType: "cidr" | "domain";
  match: string;
  interfaceIndex: number;
  interfaceAlias: string;
  interfaceGuid: string;
  nextHop: string;
  metric: number;
  enabled: boolean;
  applied: string[];
  resolvedIps: string[];
  lastTtl: number;
  lastResolvedAt: string;
  hits: number;
  createdAt: string;
}

export interface RuleConflict {
  ruleIds: string[];
  reason: string;
  severity: string;
}

export interface RouteInput {
  family: Family;
  destination: string;
  nextHop: string;
  interfaceIndex: number;
  metric: number;
  persistent: boolean;
}

export interface RuleInput {
  name: string;
  matchType: "cidr" | "domain";
  match: string;
  interfaceIndex: number;
  nextHop: string;
  metric: number;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ResolvedRoute {
  target: string;
  interfaceIndex: number;
  interfaceAlias: string;
  nextHop: string;
  destinationPrefix: string;
  routeMetric: number;
  protocol: string;
  error?: string;
}

export interface DoctorReport {
  generatedAt: string;
  admin: boolean;
  adapterCount: number;
  upCount: number;
  routeCount: number;
  ruleCount: number;
  default4: RouteEntry | null;
  default6: RouteEntry | null;
  lockedCount: number;
  lockStatus: LockStatus | null;
  checks: DoctorCheck[];
  resolved: ResolvedRoute | null;
}

/** Everything one `snapshot` core call returns: the whole dashboard state in one process. */
export interface CoreSnapshot {
  adapters: Adapter[];
  routes: RouteEntry[];
  rules: BindRule[];
  conflicts: RuleConflict[];
  locked: LockedRoute[];
  lockStatus: LockStatus | null;
  audit: AuditEntry[];
  routeHistory: RouteHistoryEntry[];
  report: DoctorReport;
}

export interface ApplyDiff {
  action: "add" | "skip" | "rolled-back";
  destination: string;
  interfaceIndex: number;
  nextHop: string;
  metric?: number;
  ruleId: string;
  ruleName: string;
  reason: string;
}

export interface ApplyResult {
  success: boolean;
  rolledBack: boolean;
  applied: { ruleId: string; name: string; destination: string; interfaceIndex: number; nextHop: string; metric?: number; ok: boolean }[];
  errors: { ruleId: string; name: string; destination: string; error: string }[];
  diff: ApplyDiff[];
}

export interface NettestRecord {
  type?: string;
  value: string;
  ttl?: number;
}

export interface NettestResult {
  kind: "ping" | "port" | "dns" | "traceroute";
  target: string;
  port?: number;
  success: boolean;
  summary: string;
  lines: string[];
  records: NettestRecord[];
}

export interface AuditEntry {
  at: string;
  action: string;
  detail: string;
  admin: boolean;
  /** The equivalent CLI command, e.g. `netroute.cmd routes add -Destination 10.20.0.0/16 …`. */
  command?: string;
  /** The concrete Windows commands the core executed, in order. */
  steps?: string[];
}

export interface RuleTestMatch {
  ruleId: string;
  name: string;
  matchType: "cidr" | "domain";
  match: string;
  interfaceIndex: number;
  interfaceAlias: string;
  nextHop: string;
  metric: number;
  priority: number;
  applied: string[];
}

export interface RuleTestRoute {
  ip: string;
  ttl: number;
  destination: string | null;
  interfaceIndex: number | null;
  interfaceAlias: string;
  nextHop: string;
  metric: number | null;
  protocol: string;
}

export interface RuleTestResult {
  target: string;
  isDomain: boolean;
  resolvedIps: { ip: string; ttl: number }[];
  matched: RuleTestMatch | null;
  matches: RuleTestMatch[];
  ipRoutes: RuleTestRoute[];
  effective: boolean;
}

export interface DomainRefreshResult {
  changed: { ruleId: string; name: string; domain: string; oldIps: string[]; newIps: string[]; ttl: number }[];
  errors: { ruleId: string; name: string; error: string }[];
}
