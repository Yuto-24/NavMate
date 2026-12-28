import { ApplicationError } from "../../src/application";
// Test-only entry: actual App and local Application; synthetic invalid import, no personal files.
import { flushSync } from "react-dom";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "../../src/app.css";
import "@fontsource-variable/noto-sans-jp";
import App from "../../src/App";
import { localMode } from "../../src/executionMode";
import { CalculationProgressOverlay } from "../../src/components/CalculationProgressOverlay";
import { LegacyMigrationBoundary } from "../../src/components/LegacyAccountControl";
import { browserPlatform } from "../../src/browserPlatform";
import { BrowserFileInput, type FileInputProps } from "../../src/BrowserFileInput";
function NotificationFileInput(props: FileInputProps) {
  return <><BrowserFileInput {...props} /><button type="button" disabled={props.busy}
    style={{position:"fixed",left:16,bottom:16,zIndex:1000,width:140,maxWidth:140}}
    onClick={() => props.onFile(new File(["not a route"], "test.txt"))}>Test: invalid route</button><button type="button" disabled={props.busy}
    style={{position:"fixed",left:170,bottom:16,zIndex:1000,width:140,maxWidth:140}}
    onClick={() => props.onFile(new File([`<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Test</name><LineString><coordinates>131.4486111111,31.8772222222,0 131.5,32.4,0 131.7372222222,33.4794444444,0</coordinates></LineString></Placemark></Document></kml>`], "synthetic.kml"))}>Test: valid route</button></>;
}
import { startApplication } from "../../src/createApplication";

const root = document.getElementById("root");
if (!root) {
  throw new Error("NavMate root element is unavailable");
}

const view = createRoot(root);
let generation = 0;
startApplication(browserPlatform, ({ application, platform }) => {
  if (new URLSearchParams(location.search).has("committed-focus")) {
    const confirm = application.confirmRoute.bind(application);
    application.confirmRoute = async input => {
      const committed = await confirm(input);
      throw new ApplicationError("Test: committed route failure", "TEST_COMMITTED", {operation:"confirmRoute"}, committed);
    };
    application.saveProject = async () => { throw new Error("Test: unrelated save failure"); };
  }
  if (new URLSearchParams(location.search).has("fail-new")) {
    application.newWork = async () => { throw new Error("Test: new work failed"); };
  }
  if (new URLSearchParams(location.search).has("fail-load")) {
    const load = application.loadProject.bind(application);
    let attempts = 0;
    application.loadProject = async (...args) => {
      if (++attempts === 1) throw new Error("Test: load failed");
      if (attempts === 2) return null; // Same cancellation result as confirmDiscard rejection.
      return load(...args);
    };
  }
  if (new URLSearchParams(location.search).has("fail-link")) {
    let attempts = 0;
    platform.openExternalUrl = () => { if (++attempts === 1) throw new Error("Test: source link failed"); };
  }
  if (new URLSearchParams(location.search).has("pending-import")) {
    const mode = new URLSearchParams(location.search).get("pending-import");
    platform.clipboard.readText = async () => { if (mode === "denied") throw new Error("Test: clipboard denied"); return ""; };
    const originalImport = application.importRoute.bind(application);
    application.importRoute = async input => {
      if (input.filename === "pending.kmz") throw new ApplicationError("Select document", "KMZ_DOCUMENT_SELECTION_REQUIRED", {candidates:["a.kml","b.kml"]});
      return originalImport(input);
    };
  }
  if (new URLSearchParams(location.search).has("pending-sea") && application.seaPlan) {
    const plan = application.seaPlan.bind(application);
    function gate() {
      return { started: Promise.withResolvers<void>(), resume: Promise.withResolvers<void>(),
        completed: Promise.withResolvers<void>() };
    }
    const control = { active: null as "previous" | "retry" | null, previous: gate(), retry: gate() };
    (window as any).seaTest = Object.assign(control, {
      async settled() {
        const intervals = (await plan()).intervals.filter(interval => interval.geometry_valid);
        return intervals.length > 0 && intervals.every(({ terrain }) =>
          terrain.evaluated && terrain.required > 0 && !terrain.not_acquired && !terrain.invalid);
      },
    });
    application.seaPlan = async () => {
      const held = control.active && control[control.active];
      const result = await plan();
      if (held) {
        held.started.resolve();
        await held.resume.promise;
        held.completed.resolve();
      }
      return result;
    };
  }
  const reviewSea = new URLSearchParams(location.search).get("review-sea");
  if (reviewSea === "failure" && application.seaPlan && application.updateSea) {
    const plan = application.seaPlan.bind(application);
    let lastKey: string | undefined;
    application.seaPlan = async () => {
      const result = await plan();
      lastKey = result.intervals.at(-1)?.key;
      return result;
    };
    const update = application.updateSea.bind(application);
    let failNext = true;
    const control = {
      failed: Promise.withResolvers<void>(),
      failNextSave() {
        this.failed = Promise.withResolvers<void>();
        failNext = true;
      },
      paused: false,
      started: Promise.withResolvers<void>(),
      resume: Promise.withResolvers<void>(),
      pauseFinalSave() {
        this.started = Promise.withResolvers<void>();
        this.resume = Promise.withResolvers<void>();
        this.paused = true;
      },
    };
    (window as any).seaReview = control;
    application.updateSea = async input => {
      if (control.paused && lastKey && input.terrain?.[lastKey]) {
        control.paused = false;
        control.started.resolve();
        await control.resume.promise;
      }
      const result = await update(input);
      if (failNext) {
        failNext = false;
        control.failed.resolve();
        throw new ApplicationError("Test: SEA save failed", "LOCAL_STORAGE_FAILED", {}, result);
      }
      return result;
    };
  }
  // Unmount the previous account immediately, including dialogs and pending UI work.
  flushSync(() => view.render(
    <StrictMode>{localMode
      ? <App key={++generation} application={application} platform={platform} FileInput={NotificationFileInput} />
      : <LegacyMigrationBoundary><App application={application} platform={platform} FileInput={NotificationFileInput} /></LegacyMigrationBoundary>}</StrictMode>,
  ));
}, progress => {
  flushSync(() => view.render(progress.error
    ? <main className="loading-screen"><p role="alert">{progress.error}</p><p>Legacyのデータは保持されています。</p><button onClick={progress.retry}>再試行</button><button onClick={progress.signOut}>ログアウト</button></main>
    : <CalculationProgressOverlay title="NavMateへ引継ぎ中" percent={progress.percent} message={progress.message} onSignOut={progress.signOut} />));
}).catch(() => view.render(
  <main className="loading-screen">
    <p role="alert">起動できませんでした。画面を再読み込みしてください。</p>
    <button onClick={() => window.location.reload()}>再読み込み</button>
  </main>,
));
