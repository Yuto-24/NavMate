import { Button } from "./components/ui";
import { flushSync } from "react-dom";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "./app.css";
import "@fontsource-variable/noto-sans-jp";
import App from "./App";
import { ShareBoundary } from "./components/ProjectShare";
import { shareEnabled, type WorkspaceStart } from "./projectShare";
import { localMode } from "./executionMode";
import { LegacyMigrationBoundary } from "./components/LegacyAccountControl";
import { browserPlatform } from "./browserPlatform";
import { BrowserFileInput } from "./BrowserFileInput";
import { startApplication } from "./createApplication";
import { StartupLayout } from "./components/Header";
import { StartupScreen } from "./components/StartupScreen";
import { authenticationProgress, StartupProgressStore } from "./startupProgress";

const root = document.getElementById("root");
if (!root) {
  throw new Error("NavMate root element is unavailable");
}

const view = createRoot(root);
if (localMode) flushSync(() => view.render(<StartupLayout><StartupScreen /></StartupLayout>));
let generation = 0;
let migrationStartup: StartupProgressStore | undefined;
startApplication(browserPlatform, ({ application, platform }) => {
  if (migrationStartup) application.startup?.restart(true);
  migrationStartup = undefined;
  // Unmount the previous account immediately, including dialogs and pending UI work.
  generation++;
  const app = (start?: WorkspaceStart) => <App start={start} key={generation} application={application} platform={platform} FileInput={BrowserFileInput} />;
  flushSync(() => view.render(
    <StrictMode>{shareEnabled ? <ShareBoundary key={generation} application={application}>{app}</ShareBoundary>
      : localMode ? app() : <LegacyMigrationBoundary>{app()}</LegacyMigrationBoundary>}</StrictMode>,
  ));
}, progress => {
  migrationStartup ??= new StartupProgressStore(authenticationProgress);
  migrationStartup.update({ stage: "migration", percent: Math.min(100, Math.max(0, progress.percent)) * 0.4 });
  flushSync(() => view.render(<StartupLayout>{progress.error
    ? <main className="loading-screen">
        <p role="alert">{progress.error}</p>
        <p>Legacyのデータは保持されています。</p>
        <Button variant="primary" onClick={progress.retry}>再試行</Button>
        <Button onClick={progress.signOut}>ログアウト</Button>
      </main>
    : <StartupScreen source={migrationStartup} message={progress.message} onSignOut={progress.signOut} />}</StartupLayout>));
}).catch(() => view.render(
  <StartupLayout><main className="loading-screen">
    <p role="alert">起動できませんでした。画面を再読み込みしてください。</p>
    <Button variant="secondary" onClick={() => window.location.reload()}>再読み込み</Button>
  </main></StartupLayout>,
));
