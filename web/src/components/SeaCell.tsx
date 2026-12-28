import { LoaderCircle } from "lucide-react";
import type { SeaInterval } from "../sea";
import { Button } from "./ui";

export function seaValueText(interval: SeaInterval) {
  return interval.automatic_ft == null ? "未確定" : `${interval.automatic_ft}${interval.reference ? "*" : ""}`;
}

export interface SeaPeakSelection {
  key?: string;
  select: (key: string | null) => void;
}

export function SeaCell({ interval, loading = false, selection }: {
  interval?: SeaInterval;
  loading?: boolean;
  selection?: SeaPeakSelection;
}) {
  const value = interval ? seaValueText(interval) : "";
  const pending = Boolean(loading && interval?.geometry_valid);
  const selected = selection?.key === interval?.key;
  return <td className="nav-log-sea-cell" data-display-text={value}>
    {pending
      ? <span className="sea-loading">
          <LoaderCircle className="sea-loading-icon" aria-hidden="true" size={14} />
          {interval?.automatic_ft == null ? "取得中" : value}
        </span>
      : selection && interval?.peak && interval.automatic_ft != null
        ? <Button variant="plain" size="table" aria-pressed={selected}
            aria-label={`${interval.from_name}から${interval.to_name}のSEA ${value} ftの最高標高地点を地図で表示`}
            onClick={() => selection.select(selected ? null : interval.key)}>{value}</Button>
        : value}
  </td>;
}
