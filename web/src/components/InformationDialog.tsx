import { tcaSectors } from "../tca";
import { Button, Dialog, Disclosure, IconButton } from "./ui";
import { devSharedMode, localMode } from "../executionMode";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { KnownIssue, ReleaseBlock, ReleaseNote } from "../releaseNotes";

function InlineText({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/g).map((part, index) => part.startsWith("`") && part.endsWith("`")
    ? <code key={index}>{part.slice(1, -1)}</code> : part)}</>;
}

function ReleaseBlocks({ blocks }: { blocks: ReleaseBlock[] }) {
  return <>{blocks.map((block, index) => block.kind === "paragraph" ? (
    <p key={index}><InlineText text={block.text} /></p>
  ) : (
    <ul key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}><InlineText text={item.text} /></li>)}</ul>
  ))}</>;
}

interface InformationDialogProps {
  open: boolean;
  releases: ReleaseNote[];
  knownIssues: KnownIssue[];
  onClose: () => void;
  onOpenExternalUrl?: (url: string) => void;
  onOpened: () => void;
}

export function InformationDialog({ open, releases, knownIssues, onClose, onOpened, onOpenExternalUrl }: InformationDialogProps) {
  const unreleased = __LOCAL_UNRELEASED__;
  const [activeTab, setActiveTab] = useState("history");
  useEffect(() => {
    if (open) onOpened();
  }, [onOpened, open]);
  return <Dialog open={open} className="information-dialog" labelledBy="information-dialog-title" onClose={onClose}>
      <div className="modal-heading">
        <div><h2 id="information-dialog-title">お知らせ</h2><p>NavMateのお知らせ</p></div>
        <IconButton onClick={onClose} aria-label="お知らせを閉じる" data-modal-autofocus><X aria-hidden="true" size={20} /></IconButton>
      </div>
      <details className="map-source-details" onClick={event => {
        const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
        if (link && onOpenExternalUrl && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onOpenExternalUrl(link.href); }
      }}>
        <summary>地図の出典</summary>
        <p>標準地図・写真背景の下地：© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></p>
        <p>衛星・空中写真：<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer">地理院タイル</a>。表示倍率に応じて全国最新写真と衛星画像を重ねています。</p>
        <p>衛星画像：Landsat8画像（GSI,TSIC,GEO Grid/AIST）、Landsat8画像（courtesy of the U.S. Geological Survey）、海底地形（GEBCO）。全国最新写真：GRUS画像（© Axelspace）を含みます。</p>
        <p><a href="https://maps.gsi.go.jp/#8/31.89/131.62/&ls=std%7Ckokuarea_tokubetsukanseiku&disp=11" target="_blank" rel="noopener noreferrer">特別管制区：国土交通省航空局（地理院地図配信）</a></p>
        {localMode && <p><a href="https://top.swim.mlit.go.jp/swim/" target="_blank" rel="noopener noreferrer">航空情報センター AIP</a></p>}
        {localMode && <Disclosure title="TCA（一部収録）の収録範囲">
          <p>{new Set(tcaSectors.map(s => s.area)).size}区域{tcaSectors.length}区画を破線で参考表示しています。収録区域にも未収録の区画があります。鹿児島TCAは鹿児島・宮崎の各管制圏と各特別管制区の直上4区画のみ、那覇TCAは図示された4つの高度区画を再構成しています。仙台は未収録です。</p>
          <p>NOTAM・実際の運用状況は未反映</p>
          <p>出典：国土交通省航空局 AIP Japan（GEN 3.3・AD 2・ENR）を加工</p>
          {tcaSectors.map(({ area, sector, lower, upper, below, hours, chart, effective, pca }) => (
            <p key={area + sector}>
              <strong>{area} {sector}　{below && <>{below[0].toLocaleString("ja-JP")}–{below[1].toLocaleString("ja-JP")} ft・</>}{lower.toLocaleString("ja-JP")}–{upper.toLocaleString("ja-JP")} ft</strong>
              <br />{hours}<br />{chart}｜発効 {effective}
              {pca && <><br />{pca.chart}｜発効 {pca.effective}</>}
            </p>
          ))}
        </Disclosure>}
      </details>
      {unreleased && <div role="tablist" className="information-tabs">
        {([ ["history", "お知らせ"], ["unreleased", "未リリース"] ] as const).map(([id, label]) => <Button
          key={id} id={`information-tab-${id}`} variant="secondary" role="tab" aria-selected={activeTab === id}
          aria-controls={`information-panel-${id}`} tabIndex={activeTab === id ? 0 : -1}
          onClick={() => setActiveTab(id)} onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? "history" : event.key === "End" ? "unreleased"
              : activeTab === "history" ? "unreleased" : "history";
            setActiveTab(next);
            document.getElementById(`information-tab-${next}`)?.focus();
          }}>{label}</Button>)}
      </div>}
      {unreleased && activeTab === "unreleased" && <div role="tabpanel" id="information-panel-unreleased" aria-labelledby="information-tab-unreleased">
        <dl className="information-build">
          {unreleased.baseline && <><dt>基準リリース</dt><dd><a href={`https://github.com/Yuto-24/NavMate/releases/tag/v${unreleased.baseline.version}`} target="_blank" rel="noopener noreferrer">v{unreleased.baseline.version}</a></dd></>}
          <dt>稼働中コミット</dt><dd><a href={`https://github.com/Yuto-24/NavMate/commit/${unreleased.head}`} target="_blank" rel="noopener noreferrer"><code>{unreleased.head}</code></a></dd>
        </dl>
        {unreleased.status === "unavailable" ? <p role="status">未リリースの変更を取得できませんでした。次回ビルド時に再取得します。</p>
          : unreleased.entries.length === 0 ? <p>未リリースの変更はありません。</p>
          : unreleased.entries.map(entry => <article key={entry.number} className="information-release">
            <h3><a href={`https://github.com/Yuto-24/NavMate/pull/${entry.number}`} target="_blank" rel="noopener noreferrer">#{entry.number} {entry.title}</a></h3>
            <p className="information-pending-notes"><InlineText text={entry.notes} /></p>
          </article>)}
      </div>}
      {(!unreleased || activeTab === "history") && <div {...(unreleased ? { role: "tabpanel", id: "information-panel-history", "aria-labelledby": "information-tab-history" } : {})}>
      {devSharedMode && <section aria-labelledby="shared-storage-heading">
        <h3 id="shared-storage-heading">保存と同期</h3>
        <p>ログインすると、個人プロジェクトが同期されます。未ログイン時は開発用の共通プロジェクトを利用します。</p>
        <p>端末内の保存データは、ブラウザのデータ削除などで失われることがあります。</p>
      </section>}
      {import.meta.env.VITE_CALCULATION_MODE === "local" && !devSharedMode && <section aria-labelledby="local-storage-heading">
        <h3 id="local-storage-heading">保存と同期</h3>
        <p>ログインすると、プロジェクトと計算結果が同期されます。</p>
        <p>未ログイン時は端末内に保存され、ブラウザのデータ削除などで失われることがあります。</p>
      </section>}
      {knownIssues.length > 0 && <section className="information-known-issues" aria-labelledby="known-issues-heading">
        <h3 id="known-issues-heading">既知の不具合</h3>
        {knownIssues.map((issue) => <article key={issue.id} className="information-known-issue">
          <h4>{issue.title}</h4>
          <p>{issue.description.join("\n")}</p>
          {issue.sections.map((section) => <section key={section.title}>
            <h5>{section.title}</h5><ul>{section.items.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </section>)}
        </article>)}
      </section>}
      <h3 className="information-history-heading">更新履歴</h3>
      <div className="information-release-list">
        {releases.map((release) => <article key={release.version} className="information-release">
          <header><h3>v{release.version}</h3></header>
          <ReleaseBlocks blocks={release.summary} />
          {release.sections.map((section) => <section key={section.title}><h4>{section.title}</h4><ReleaseBlocks blocks={section.blocks} /></section>)}
        </article>)}
      </div>
      </div>}
  </Dialog>;
}
