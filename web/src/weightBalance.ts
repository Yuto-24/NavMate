export type WbKind = "aircraft" | "instructor" | "baggage" | "profile";
type Person = { name: string; weightLb: number };
export type WbValues = {
  aircraft: { registration: string; emptyWeightLb: number; armIn: number; momentLbIn: number; applicability: string };
  instructor: Person;
  baggage: { fixedLb: number; perPersonLb: number };
  profile: Person;
};
export type WbRow<K extends WbKind = WbKind> = { id: string; revision: number; value: WbValues[K] };
export interface WbRepository {
  list<K extends WbKind>(kind: K): Promise<WbRow<K>[]>;
  save<K extends WbKind>(kind: K, row: WbRow<K>): Promise<WbRow<K> | null>;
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
      return keys === 5 && /^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(id) && v.registration === id
        && positive(v.emptyWeightLb) && positive(v.armIn) && positive(v.momentLbIn) && text(v.applicability);
    case "baggage":
      return id === "baggage" && keys === 2 && nonnegative(v.fixedLb) && nonnegative(v.perPersonLb);
    case "profile":
    case "instructor":
      return (kind === "profile" ? id === "profile" : /^[a-zA-Z0-9-]+$/.test(id))
        && keys === 2 && text(v.name) && positive(v.weightLb);
    default: return false;
  }
}

export function nextWbRow<K extends WbKind>(kind: K, row: WbRow<K>, current: WbRow<K> | undefined): WbRow<K> | null {
  if (!validWbValue(kind, row.id, row.value)) throw new Error("WB_INVALID");
  if (row.revision !== (current?.revision ?? 0)) return null;
  return { id: row.id, revision: row.revision + 1, value: row.value };
}
