import { DurableObject } from "cloudflare:workers";

const day = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
});
const valid = n => Number.isSafeInteger(n) && n >= 0;

export function reservedBytes(used, bytes, limit) {
  const total = used === undefined ? 0 : used.reservedBytes;
  if (!valid(total) || !valid(limit) || !valid(bytes) || total + bytes > limit) return null;
  return total + bytes;
}

export class ShareQuota extends DurableObject {
  reserve(reads, writes, deletes, issuedBytes, headroom = 0, maintenance = false) {
    if (typeof maintenance !== "boolean") return false;
    const caps = maintenance ? this.env.SHARE_MAINTENANCE : this.env.SHARE_BUDGET;
    const counter = maintenance ? "maintenance" : "usage";
    if (!caps || ![reads, writes, deletes, issuedBytes, headroom, caps.reads, caps.writes,
      caps.deletes, caps.issuedBytes].every(valid)) return false;

    // Reserve against the Pacific day before work. Failed attempts still consume the reservation.
    const today = day.format(Date.now());
    const kv = this.ctx.storage.kv;
    const used = kv.get(counter);
    const daily = used?.day === today ? used : { reads: 0, writes: 0, deletes: 0, issuedBytes: 0 };
    const next = {
      day: today,
      reads: daily.reads + reads,
      writes: daily.writes + writes,
      deletes: daily.deletes + deletes,
      issuedBytes: daily.issuedBytes + issuedBytes,
    };
    if (caps.maxReservedBytes !== undefined) {
      next.reservedBytes = reservedBytes(used, issuedBytes, caps.maxReservedBytes);
      if (next.reservedBytes === null) return false;
    }
    if (next.reads + headroom > caps.reads || next.writes > caps.writes ||
        next.deletes > caps.deletes || next.issuedBytes > caps.issuedBytes) return false;
    kv.put(counter, next);
    return true;
  }
}
