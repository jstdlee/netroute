import type { BindRule, RuleConflict } from "./types";

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = (value * 256 + Number(part)) >>> 0;
  }
  return value;
}

function cidrOverlap(a: string, b: string): boolean {
  const [addrA, prefixAStr] = a.split("/");
  const [addrB, prefixBStr] = b.split("/");
  if (!addrA || !addrB) return false;
  if (addrA.includes(":") || addrB.includes(":")) return addrA === addrB;
  const ia = ipv4ToInt(addrA);
  const ib = ipv4ToInt(addrB);
  const pa = Number(prefixAStr);
  const pb = Number(prefixBStr);
  if (ia === null || ib === null || !Number.isInteger(pa) || !Number.isInteger(pb)) return false;
  const minPrefix = Math.min(pa, pb);
  const mask = minPrefix === 0 ? 0 : (0xffffffff << (32 - minPrefix)) >>> 0;
  return ((ia & mask) >>> 0) === ((ib & mask) >>> 0);
}

/** Mirrors Get-RuleConflicts in scripts/netroute.ps1. Array order = priority (earlier wins). */
export function detectRuleConflicts(rules: BindRule[]): RuleConflict[] {
  const conflicts: RuleConflict[] = [];
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const a = rules[i];
      const b = rules[j];
      if (a.matchType === "domain" && b.matchType === "domain" && a.match.toLowerCase() === b.match.toLowerCase()) {
        conflicts.push({
          ruleIds: [a.id, b.id],
          reason: `同一域名被多条规则匹配（#${i + 1} 优先）`,
          severity: "warning",
        });
        continue;
      }
      if (a.matchType === "cidr" && b.matchType === "cidr" && cidrOverlap(a.match, b.match)) {
        conflicts.push({
          ruleIds: [a.id, b.id],
          reason: `网段重叠（#${i + 1} 与 #${j + 1}，靠前的优先）`,
          severity: "warning",
        });
      }
    }
  }
  return conflicts;
}
