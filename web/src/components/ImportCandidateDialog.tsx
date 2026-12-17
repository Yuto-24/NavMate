import { Button, Dialog, Select } from "./ui";
import type { RouteCandidate } from "../types";

export function ImportCandidateDialog({ open, candidates, selected, busy, onSelect, onCancel, onConfirm }: {
  open: boolean; candidates: RouteCandidate[]; selected: string; busy: boolean;
  onSelect: (key: string) => void; onCancel: () => void; onConfirm: () => void;
}) {
  return <Dialog open={open} className="compact-modal" labelledBy="import-candidate-title"
    busy={busy} onClose={onCancel}>
      <h2 id="import-candidate-title">経路選択</h2>
      <p>使用する飛行経路を選択してください。</p>
      <label className="field-group"><span>経路選択</span>
        <Select data-modal-autofocus value={selected} disabled={busy} onChange={event => onSelect(event.target.value)}>
          <option value="">経路を選択してください</option>
          {candidates.map((candidate, index) => <option key={`${candidate.kind}:${candidate.index}`} value={`${candidate.kind}:${candidate.index}`}>
            {index + 1}. {candidate.containerPath?.join(" / ") || candidate.name} · {candidate.vertexCount}点
          </option>)}
        </Select>
      </label>
      <div className="modal-actions">
        <Button variant="secondary" disabled={busy} onClick={onCancel}>キャンセル</Button>
        <Button variant="primary" disabled={busy || !candidates.some(candidate => `${candidate.kind}:${candidate.index}` === selected)} onClick={onConfirm}>KMLを取り込む</Button>
      </div>
  </Dialog>;
}
