import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Pencil, X } from "lucide-react";
import "@fontsource-variable/noto-sans-jp";
import "./app.css";
import { Button, Checkbox, ModeCheckbox, SegmentedControl, Dialog, IconButton, Input, Section, Select, TextArea } from "./components/ui";

function Catalog() {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState("個人");
  const [rounding, setRounding] = useState(true);
  const [busy, setBusy] = useState(false);
  return <>
    <h1>NavMate 共通UIカタログ</h1>
    <Section title="Button" actions={<IconButton aria-label="編集"><Pencil size={16} /></IconButton>}>
      <Button variant="primary">保存</Button>
      <Button variant="action" size="large">NAV LOGを作る</Button>
      <Button size="map">経路を編集</Button>
      <IconButton size="map" tone="primary" aria-label="CP追加を閉じる"><X aria-hidden="true" size={30} strokeWidth={3} /></IconButton>
      <Button variant="secondary">キャンセル</Button>
      <Button variant="outline">NAV LOGを再計算</Button>
      <Button variant="danger">削除</Button>
      <Button variant="plain">詳細</Button>
      <Button variant="plain" size="table" aria-pressed={false}>4000</Button>
      <Button variant="plain" size="table" aria-pressed>4000*</Button>
      <Button disabled>保存</Button>
    </Section>
    <Section title="Input / Select / Checkbox / TextArea">
      <label>FUEL gal <Input type="number" defaultValue={90} /></label>
      <label>気象モード <Select><option>FTD固定気象</option><option>予報気象</option></Select></label>
      <label className="checkbox-row"><Checkbox defaultChecked /><span>RUN UP あり</span></label>
      <label className="checkbox-row"><Checkbox disabled /><span>A/C ON</span></label>
      <label><Checkbox swatch="#225c4d" defaultChecked /> 特別管制区（PCA）</label>
      <ModeCheckbox defaultChecked>RAD反方位</ModeCheckbox>
      <SegmentedControl name="rounding" label="四捨五入モード" value={rounding} onChange={setRounding}
        options={[{ value: false, label: "通常" }, { value: true, label: "四捨五入" }]} />
      <SegmentedControl size="large" name="wb-kind" label="W&B設定の項目切替" value={section} onChange={setSection}
        options={["個人", "教官", "手荷物", "機体"].map(label => ({ label, value: label }))} />
      <TextArea aria-label="KML/XML" placeholder="KML/XML" />
    </Section>
    <Section title="Dialog">
      <Button onClick={() => setOpen(true)}>ダイアログを開く</Button>
      <Dialog open={open} onClose={() => setOpen(false)} busy={busy} labelledBy="dialog-title">
        <h2 id="dialog-title">Dialog</h2>
        <label><Checkbox checked={busy} onChange={event => setBusy(event.target.checked)} /> 入力内容を確認しています（処理中）</label>
        <div className="modal-actions">
          <Button disabled={busy} onClick={() => setOpen(false)}>閉じる</Button>
        </div>
      </Dialog>
    </Section>
  </>;
}

createRoot(document.getElementById("catalog")!).render(<Catalog />);
