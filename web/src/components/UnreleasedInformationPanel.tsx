import { presentUnreleased } from "../releaseNotes";

export function InlineText({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/g).map((part, index) => part.startsWith("`") && part.endsWith("`")
    ? <code key={index}>{part.slice(1, -1)}</code> : part)}</>;
}

export function UnreleasedInformationPanel({ unreleased }: { unreleased: LocalUnreleasedNotes }) {
  const presentation = presentUnreleased(unreleased);
  return <div role="tabpanel" id="information-panel-unreleased" aria-labelledby="information-tab-unreleased">
    <dl className="information-build">
      {presentation.baseline && <><dt>基準リリース</dt><dd><a href={presentation.baseline.url} target="_blank" rel="noopener noreferrer">{presentation.baseline.label}</a></dd></>}
      <dt>稼働中コミット</dt><dd><a href={presentation.head.url} target="_blank" rel="noopener noreferrer"><code>{presentation.head.label}</code></a></dd>
    </dl>
    {presentation.message ? <p role={presentation.unavailable ? "status" : undefined}>{presentation.message}</p>
      : presentation.entries.map(entry => <article key={entry.number} className="information-release">
        <h3><a href={entry.url} target="_blank" rel="noopener noreferrer">{entry.label}</a></h3>
        <p className="information-pending-notes"><InlineText text={entry.notes} /></p>
      </article>)}
  </div>;
}
