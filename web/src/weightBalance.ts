export type WbKind = "aircraft" | "instructor" | "baggage" | "profile";
type Person = { name: string; weightLb: number };
export type WbValues = {
  aircraft: { registration: string; emptyWeightLb: number; momentIndex: number; applicability: string };
  instructor: Person;
  baggage: { fixedLb: number; perPersonLb: number };
  profile: Person;
};
export type WbRow<K extends WbKind = WbKind> = { id: string; revision: number; value: WbValues[K]; withdrawn?: true };
export type WbShared = Exclude<WbKind, "profile">;
export type WbAction = "save" | "withdraw" | "restore";
export type WbChange = { before: WbRow | null; after: WbRow; at: Date };
export interface WbRepository {
  list<K extends WbKind>(kind: K, includeWithdrawn?: boolean): Promise<WbRow<K>[]>;
  history(kind: WbShared, id: string): Promise<WbChange[]>;
  save<K extends WbKind>(kind: K, row: WbRow<K>, action?: WbAction): Promise<WbRow<K> | null>;
}

const positive = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
const nonnegative = (value: unknown) => value === 0 || positive(value);
const text = (value: unknown) => typeof value === "string" && !!value.trim();

export function validWbValue<K extends WbKind>(kind: K, id: string, value: unknown): value is WbValues[K] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).length;
  switch (kind) {
    case "aircraft":
      return keys === 4 && /^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(id) && v.registration === id
        && positive(v.emptyWeightLb) && positive(v.momentIndex) && text(v.applicability);
    case "baggage":
      return id === "baggage" && keys === 2 && nonnegative(v.fixedLb) && nonnegative(v.perPersonLb);
    case "profile":
    case "instructor":
      return (kind === "profile" ? id === "profile" : /^[a-zA-Z0-9-]+$/.test(id))
        && keys === 2 && text(v.name) && positive(v.weightLb);
    default: return false;
  }
}

export function nextWbRow<K extends WbKind>(kind: K, row: WbRow<K>, current: WbRow<K> | undefined,
  action: WbAction = "save"): WbRow<K> | null {
  if (!validWbValue(kind, row.id, row.value)) throw new Error("WB_INVALID");
  if (row.revision !== (current?.revision ?? 0)) return null;
  const revision = row.revision + 1;
  if (action === "save") {
    if (current?.withdrawn || row.withdrawn) throw new Error("WB_INVALID");
    return { id: row.id, revision, value: row.value };
  }
  if (!current || (kind !== "aircraft" && kind !== "instructor")
    || action !== (current.withdrawn ? "restore" : "withdraw")) throw new Error("WB_INVALID");
  return { id: row.id, revision, value: current.value, ...(action === "withdraw" && { withdrawn: true }) };
}
