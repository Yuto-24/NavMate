import { Button, Dialog, IconButton, TextArea } from "./ui";
import { X } from "lucide-react";
import { type RefObject } from "react";

interface PasteDialogProps {
  open: boolean;
  value: string;
  message: string | null;
  returnFocusRef: RefObject<HTMLElement | null>;
  busy: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  onChooseFile?: () => void;
  onImport: () => void;
}

export function PasteDialog({
  open,
  value,
  message,
  returnFocusRef,
  busy,
  onChange,
  onClose,
  onChooseFile,
  onImport,
}: PasteDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} busy={busy} returnFocusRef={returnFocusRef}
      labelledBy="paste-dialog-title" describedBy={message ? "paste-dialog-message" : undefined}>
        <div className="modal-heading">
          <div>
            <h2 id="paste-dialog-title">KML/XMLを貼り付け</h2>
            <p>Google EarthからコピーしたKML全文を入力してください。</p>
          </div>
          <IconButton
            onClick={onClose}
            aria-label="閉じる"
            disabled={busy}
          >
            <X aria-hidden="true" size={20} />
          </IconButton>
        </div>
        {message && <p id="paste-dialog-message" role="alert">{message}</p>}
        <TextArea
          data-modal-autofocus
          aria-label="KML/XML"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={16}
          spellCheck={false}
        />
        <div className="modal-actions">
          {onChooseFile && (
            <Button
              variant="secondary"
              onClick={onChooseFile}
              disabled={busy}
            >
              ファイルから取り込む
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            キャンセル
          </Button>
          <Button
            variant="primary"
            onClick={onImport}
            disabled={!value.trim() || busy}
          >
            貼付KMLを読み込む
          </Button>
        </div>
    </Dialog>
  );
}
