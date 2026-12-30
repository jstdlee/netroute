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
}

export interface DomainRefreshResult {
  changed: { ruleId: string; name: string; domain: string; oldIps: string[]; newIps: string[]; ttl: number }[];
  errors: { ruleId: string; name: string; error: string }[];
}
