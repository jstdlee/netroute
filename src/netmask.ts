import type { Family } from "./types";

export interface ParsedDestination {
  ok: boolean;
  cidr: string;
  family: Family;
  error?: string;
}

function maskToPrefix(mask: string): number {
  const octets = mask.split(".");
  if (octets.length !== 4) return -1;
  const values: number[] = [];
  for (const octet of octets) {
    if (!/^\d{1,3}$/.test(octet)) return -1;
    const n = Number(octet);
    if (n < 0 || n > 255) return -1;
    values.push(n);
  }
  const bits = values.map((v) => v.toString(2).padStart(8, "0")).join("");
  if (!/^1*0*$/.test(bits)) return -1;
  return bits.replace(/0/g, "").length;
}

/**
 * Accepts all of:
 *   10.20.0.0/16
 *   10.20.0.0/255.255.0.0
 *   10.20.0.0 255.255.0.0
 *   fd00::/64
 * Returns the canonical CIDR form (10.20.0.0/16) plus the address family.
 */
export function parseDestination(input: string): ParsedDestination {
  const raw = input.trim();
  if (!raw) return { ok: false, cidr: "", family: "IPv4", error: "请输入目标网段" };
  const normalized = raw.replace(/\s*\/\s*/g, "/").replace(/\s+/g, "/");
  const parts = normalized.split("/");
  if (parts.length !== 2) {
    return {
      ok: false,
      cidr: "",
      family: "IPv4",
      error: "请使用 10.20.0.0/16、10.20.0.0/255.255.0.0 或 10.20.0.0 255.255.0.0",
    };
  }
  const addr = parts[0];
  const maskPart = parts[1];

  if (addr.includes(":")) {
    if (!/^[0-9a-fA-F:]+$/.test(addr) || (addr.match(/::/g) ?? []).length > 1) {
      return { ok: false, cidr: "", family: "IPv6", error: "IPv6 地址格式不正确" };
    }
    if (!/^\d{1,3}$/.test(maskPart)) {
      return { ok: false, cidr: "", family: "IPv6", error: "IPv6 只支持前缀长度（如 fd00::/64）" };
    }
    const prefix = Number(maskPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) {
      return { ok: false, cidr: "", family: "IPv6", error: "IPv6 前缀长度应为 0–128" };
    }
    return { ok: true, cidr: `${addr}/${prefix}`, family: "IPv6" };
  }

  const octets = addr.split(".");
  if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) > 255)) {
    return { ok: false, cidr: "", family: "IPv4", error: "IPv4 地址格式不正确" };
  }

  let prefix = -1;
  if (/^\d{1,2}$/.test(maskPart)) {
    prefix = Number(maskPart);
    if (prefix < 0 || prefix > 32) {
      return { ok: false, cidr: "", family: "IPv4", error: "IPv4 前缀长度应为 0–32" };
    }
  } else {
    prefix = maskToPrefix(maskPart);
    if (prefix < 0) {
      return { ok: false, cidr: "", family: "IPv4", error: "子网掩码不合法（应为 255.255.0.0 这类连续掩码）" };
    }
  }
  return { ok: true, cidr: `${addr}/${prefix}`, family: "IPv4" };
}
