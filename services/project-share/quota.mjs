import { DurableObject } from "cloudflare:workers";

const day = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
});
const valid = n => Number.isSafeInteger(n) && n >= 0;

export class ShareQuota extends DurableObject {
  reserve(reads, writes, deletes, issuedBytes) {
    const caps = this.env.SHARE_BUDGET;
    if (!caps || ![reads, writes, deletes, issuedBytes, caps.reads, caps.writes,
      caps.deletes, caps.issuedBytes].every(valid)) return false;

    // Reserve against the Pacific day before work. Failed attempts still consume the reservation.
    const today = day.format(Date.now());
    const kv = this.ctx.storage.kv;
    const used = kv.get("usage");
    const daily = used?.day === today ? used : { reads: 0, writes: 0, deletes: 0, issuedBytes: 0 };
    const next = {
      day: today,
      reads: daily.reads + reads,
      writes: daily.writes + writes,
      deletes: daily.deletes + deletes,
      issuedBytes: daily.issuedBytes + issuedBytes,
    };
    if (next.reads > caps.reads || next.writes > caps.writes ||
        next.deletes > caps.deletes || next.issuedBytes > caps.issuedBytes) return false;
    kv.put("usage", next);
    return true;
  }
}
