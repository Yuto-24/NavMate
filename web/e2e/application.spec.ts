import { advanceNotification, clearMatchingNotification, updateOperationError } from "../src/useNotificationState";
import { IDBFactory } from "fake-indexeddb";
import { AccountProjectRepository } from "../src/accountProjectRepository";
import { IndexedDbProjectRepository } from "../src/localProjectRepository";
import { browserPlatform } from "../src/browserPlatform";
import { expect, test } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { ApplicationError } from "../src/application";
import type { AutoNavLogApplication, CalculationProgress, UpdateProjectInput } from "../src/application";
import type { WebState } from "../src/types";
import { sameProjectDraft } from "../src/projectLoad";
import { LocalApplication } from "../src/localApplication";
import { LegacyApplication } from "../src/legacyApplication";
import type { LocalProjectRepository } from "../src/localProjectRepository";
import { authenticationProgress, StartupProgressStore, type StartupProgress } from "../src/startupProgress";
import { readStartupAsset } from "../src/localStartupAsset";

const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });
const state = { project: null, outcome: null, savedProjects: [] } as unknown as WebState;

test("#422 startup never regresses and each Application has its own progress lifetime", () => {
  const first = new StartupProgressStore(), second = new StartupProgressStore();
  const observed: StartupProgress[] = [];
  const unsubscribe = first.subscribe(() => observed.push(first.getSnapshot()));
  first.update({ stage: "assets", percent: 60 });
  first.update({ stage: "runtime", percent: 70 });
  first.update({ stage: "assets", percent: 55 });
  first.update({ stage: "assets", percent: NaN });
  first.update({ stage: "projects", percent: 101 });
  expect(first.getSnapshot()).toEqual({ stage: "assets", percent: 60 });
  expect(second.getSnapshot()).toEqual({ stage: "runtime", percent: 5 });
  first.complete();
  first.update({ stage: "projects", percent: 98 });
  expect(first.getSnapshot()).toEqual({ stage: "assets", percent: 100 });
  unsubscribe();
  first.complete();
  expect(observed.map(value => value.percent)).toEqual([60, 100]);
});

test("#422 downloads report comparable bytes and preserve the exact asset", async () => {
  const fractions: number[] = [];
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new Uint8Array([0, 255]));
    controller.enqueue(new Uint8Array([2, 3, 4, 5]));
    controller.enqueue(new Uint8Array([6, 7]));
    controller.close();
  } });
  const bytes = await readStartupAsset(new Response(body, { headers: { "content-length": "8" } }), value => fractions.push(value));
  expect([...bytes]).toEqual([0, 255, 2, 3, 4, 5, 6, 7]);
  expect(fractions).toEqual([0.25, 0.75, 1]);
  for (const headers of [{}, { "content-length": "1", "content-encoding": "gzip" }]) {
    const progress: number[] = [];
    expect([...await readStartupAsset(new Response(new Uint8Array([1, 2]), { headers }), value => progress.push(value))]).toEqual([1, 2]);
    expect(progress).toEqual([]);
  }
  const broken = new Response(new ReadableStream({ start(controller) { controller.error(new Error("transport failed")); } }),
    { headers: { "content-length": "8" } });
  await expect(readStartupAsset(broken, () => {})).rejects.toThrow("transport failed");
});

test("#422 migration joins Local startup without regression; new work gets a fresh lifetime", () => {
  const migration = new StartupProgressStore(authenticationProgress);
  migration.update({ stage: "migration", percent: 32 });
  migration.update({ stage: "migration", percent: 0 }); // retry
  expect(migration.getSnapshot().percent).toBe(32);
  const local = new StartupProgressStore();
  local.restart(true);
  expect(local.getSnapshot().percent).toBeGreaterThan(migration.getSnapshot().percent);
  local.update({ stage: "projects", percent: 90 });
  expect(local.getSnapshot().percent).toBe(94);
  local.complete();
  expect(local.getSnapshot().percent).toBe(100);
  local.restart();
  expect(local.getSnapshot()).toEqual({ stage: "runtime", percent: 5 });
  local.update({ stage: "projects", percent: 90 });
  expect(local.getSnapshot().percent).toBe(90);
});

test("#422 startup waits for Project validation and cannot complete after an account closes", async () => {
  let finishListing!: () => void;
  let listingStarted!: () => void;
  const started = new Promise<void>(resolve => { listingStarted = resolve; });
  const listing = new Promise<void>(resolve => { finishListing = resolve; });
  let workerProgress!: (value: StartupProgress) => void;
  const repository = { list: async () => { listingStarted(); await listing; return { projects: [], unavailable: [] }; } } as unknown as LocalProjectRepository;
  const app = new LocalApplication(() => repository, () => ({
    request: async <T>(_operation: string, _body?: unknown, progress?: (value: StartupProgress) => void) => {
      workerProgress = progress!;
      progress?.({ stage: "application", percent: 89 });
      return { ...state } as T;
    }, dispose() {},
  }));
  const result = app.bootstrap();
  let settled = false;
  void result.then(() => { settled = true; }, () => { settled = true; });
  await started;
  expect(settled).toBe(false);
  expect(app.startup.getSnapshot()).toEqual({ stage: "projects", percent: 90 });
  app.dispose();
  workerProgress({ stage: "projects", percent: 100 });
  expect(app.startup.getSnapshot().percent).toBe(90);
  finishListing();
  await expect(result).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  expect(app.startup.getSnapshot().percent).toBe(90);
});

test("#422 StrictMode's live subscription receives the first queued bootstrap's progress", async () => {
  let report!: (value: StartupProgress) => void, finish!: () => void;
  let initialized = false;
  const app = new LocalApplication(() => ({
    list: async () => ({ projects: [], unavailable: [], tokens: {} }),
  }) as unknown as LocalProjectRepository, () => ({
    request: async <T>(_operation: string, _body?: unknown, progress?: (value: StartupProgress) => void) => {
      if (!initialized) {
        report = progress!;
        await new Promise<void>(resolve => { finish = resolve; });
        initialized = true;
      }
      return { ...state } as T;
    }, dispose() {},
  }));
  const first = app.bootstrap();
  const unsubscribeFirst = app.startup.subscribe(() => {});
  unsubscribeFirst();
  const values: number[] = [];
  const unsubscribeLive = app.startup.subscribe(() => values.push(app.startup.getSnapshot().percent));
  const second = app.bootstrap();
  await expect.poll(() => !!finish).toBe(true);
  try {
    report({ stage: "dependencies", percent: 45 });
    expect(values).toEqual([45]);
  } finally {
    finish();
    await Promise.all([first, second]);
    unsubscribeLive(); app.dispose();
  }
});

const update: UpdateProjectInput = {
  flight_date: "2026-09-11", departure_time_jst: "09:00",
  total_usable_fuel_gal: 90, default_variation_deg_east: 8,
};
function responses(...items: Response[]) {
  const calls: { path: string; options?: RequestInit }[] = [];
  globalThis.fetch = async (path, options) => {
    calls.push({ path: String(path), options });
    const response = items.shift();
    if (!response) throw new Error("Unexpected fetch");
    return response;
  };
  return calls;
}
function json(value: unknown, status = 200) { return Response.json(value, { status }); }

test("UI and application contract have no transport dependencies", () => {
  const source = resolve("src");
  const uiFiles = ["App.tsx", ...readdirSync(source).filter(name => /^use.*\.tsx?$/.test(name)),
    ...readdirSync(resolve(source, "components")).filter(name => /\.tsx?$/.test(name)).map(name => `components/${name}`)];
  for (const name of [...uiFiles, "application.ts"]) {
    const text = readFileSync(resolve(source, name), "utf8");
    expect(text, name).not.toMatch(/\/api\/|credentials|document\.cookie|\b401\b|new Worker|firebase[\/\"]|comlink|localClient|legacyApplication|localApplication|FastAPI|fetch\(/);
  }
  expect(readFileSync(resolve(source, "application.ts"), "utf8")).not.toMatch(/\bstatus\s*:|RequestInit|Response|\brequest\s*[<(]/);
});

test("Local uses common operations, real progress milestones, and durable repository composition", async () => {
  let created = 0, disposed = 0;
  const operations: string[] = [];
  const repository = { list: async () => ({ projects: [], unavailable: [] }), delete: async () => {},
    read: async () => { throw new ApplicationError("missing", "LOCAL_PROJECT_UNAVAILABLE"); } } as unknown as LocalProjectRepository;
  const app: AutoNavLogApplication = new LocalApplication(() => repository, () => {
    created++;
    return {
      request: async <T>(operation: string) => { operations.push(operation); return state as T; },
      dispose: () => { disposed++; },
    };
  });
  const progress: CalculationProgress[] = [];
  await app.bootstrap();
  await app.updateProject(update);
  await app.updateAndRecalculate(update);
  await app.renameRouteNode("node", "name");
  await app.replaceCheckPoints([]);
  await app.acknowledge("key", true);
  expect(await app.calculate(value => progress.push(value))).toBe(state);
  expect(progress).toEqual([{ percent: 20, message: "計算を開始しています。" }, { percent: 90, message: "計算結果を反映しています。" }]);
  expect(operations).toEqual(["bootstrap", "updateProject", "updateAndRecalculate", "renameRouteNode", "replaceCheckPoints", "acknowledge", "calculate"]);
  await expect(app.saveProject("name")).rejects.toMatchObject({ code: "PROJECT_REQUIRED" });
  await expect(app.loadProject("id")).rejects.toMatchObject({ code: "LOCAL_PROJECT_UNAVAILABLE" });
  await app.deleteProject("id");
  await app.newWork();
  await app.bootstrap();
  expect([created, disposed]).toEqual([1, 0]);
  expect(operations.slice(-2)).toEqual(["newWork", "bootstrap"]);
});

test("Local forwards Worker phases before committing the calculation", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const repository = { list: async () => ({ projects: [], unavailable: [] }) } as unknown as LocalProjectRepository;
  const app = new LocalApplication(() => repository, () => ({
    async request<T>(operation: string, _input, _startup, phase) {
      if (operation === "calculate") {
        phase!("calculation", 35);
        phase!("weather", 35);
        phase!("weather", 50);
        phase!("calculation", 70);
        started.resolve();
        await finish.promise;
      }
      return state as T;
    },
    dispose() {},
  }));
  const progress: CalculationProgress[] = [];
  await app.bootstrap();
  const calculation = app.calculate(value => progress.push(value));
  try {
    await Promise.race([started.promise, calculation]);
    expect(progress.map(value => value.percent)).toEqual([20, 35, 35, 50, 70]);
    expect(progress.slice(1).map(value => value.message)).toEqual([
      "経路と条件をもとに計算しています。", "気象データを準備しています。",
      "気象データを準備しています。", "経路と条件をもとに計算しています。",
    ]);
  } finally {
    finish.resolve();
    await calculation;
    app.dispose();
  }
  expect(progress.at(-1)?.percent).toBe(90);
});

test("Local failure never invokes Legacy or emits successful progress", async () => {
  const calls = responses(json(state));
  const domainError = new ApplicationError("catalog unavailable", "WEATHER_DISCOVERY_FAILED");
  const operations: string[] = [];
  const app = new LocalApplication(browserPlatform.persistence.createProjectRepository, () => ({
    request: async (operation: string) => { operations.push(operation); throw domainError; }, dispose() {},
  }));
  const progress: CalculationProgress[] = [];
  await expect(app.calculate(value => progress.push(value))).rejects.toBe(domainError);
  expect(operations).toEqual(["calculate"]);
  expect(progress).toEqual([{ percent: 20, message: "計算を開始しています。" }]);
  const unavailable = new LocalApplication(browserPlatform.persistence.createProjectRepository, () => { throw new Error("Worker internals"); });
  await expect(unavailable.bootstrap()).rejects.toMatchObject({ code: "APPLICATION_UNAVAILABLE" });
  expect(calls).toEqual([]);
});


test("session decoding preserves invalid text and rejects incompatible UI shapes", async () => {
  const { decodeSession, emptyCheckPointDraft } = await import("../src/applicationSession");
  const { initialPlanningForm } = await import("../src/forms");
  const session = {
    version: 1, working: { version: 1, project: null, outcome: null, destination_wind: null,
      import_result: null, import_filename: null },
    form: { ...initialPlanningForm(), tglCount: "abc", totalUsableFuelGal: "", destinationPatternAltitudeFtMsl: "123" },
    altitudeInputs: { a: "-7" }, navLogDrafts: {}, projectDraft: null,
    calculationInputsAreLocallyCurrent: false, pastedKml: "<incomplete", projectName: "",
    selectedProjectId: "", pendingKmz: null, selectedKmzDocument: "",
    checkPointDraft: { ...emptyCheckPointDraft(), latitude: "invalid" },
    nodeNameDraft: { id: null, name: "" }, vorColumns: [{ id: 0, stationIdentifier: null }],
  };
  expect(session.form.weatherMode).toBe("FORECAST");
  for (const weatherMode of ["FTD", "FORECAST"] as const) {
    const saved = { ...session, form: { ...session.form, weatherMode } };
    expect(decodeSession(JSON.stringify(saved)).form.weatherMode).toBe(weatherMode);
  }
  expect(decodeSession(JSON.stringify(session))).toEqual(session);
  const legacy = structuredClone(session) as typeof session & { form: Record<string, unknown> };
  Reflect.deleteProperty(legacy.form, "departureOrigin");
  expect(decodeSession(JSON.stringify(legacy))).toEqual(session);
  Reflect.deleteProperty(legacy.form, "departureOriginExplicit");
  expect(decodeSession(JSON.stringify(legacy)).form).toEqual({ ...session.form, departureOriginExplicit: true });
  expect(decodeSession(JSON.stringify({ ...legacy, form: { ...legacy.form, departureOrigin: "VOR" } })).form)
    .toMatchObject({ departureOrigin: "VOR", departureOriginExplicit: true });
  expect(() => decodeSession(JSON.stringify({ ...session, form: { ...session.form, departureOriginExplicit: "false" } }))).toThrow();
  expect(decodeSession(JSON.stringify({ ...session, form: { ...session.form, departureOrigin: "VOR" } })).form.departureOrigin).toBe("VOR");
  for (const departureOrigin of [null, 0, "UNKNOWN"]) {
    expect(() => decodeSession(JSON.stringify({ ...session, form: { ...session.form, departureOrigin } }))).toThrow();
  }
  const importing = { ...session, pendingImportDraft: true, selectedImportCandidate: "line:1" };
  expect(decodeSession(JSON.stringify(importing))).toEqual(importing);
  expect(() => decodeSession(JSON.stringify({ ...importing, pendingImportDraft: "true" }))).toThrow();
  expect(() => decodeSession(JSON.stringify({ ...importing, selectedImportCandidate: 1 }))).toThrow();
  expect(() => decodeSession(JSON.stringify({ ...importing, working: { ...session.working, project: { id: "x" } } }))).toThrow();

  const editing = { ...session, working: { ...session.working, project: { id: "project" } },
    editingRouteProjectId: "project", mapRouteDraft: [{ id: "node", original_node_id: "node", name: "RJFM",
      latitude_deg: 31, longitude_deg: 131, airport_id: "RJFM" }] };
  expect(decodeSession(JSON.stringify(editing))).toEqual(editing);
  const returning = { ...session, returnDepartureId: "node", mapRouteDraft: editing.mapRouteDraft,
    form: { ...initialPlanningForm(), departureAirportId: "RJFM", totalUsableFuelGal: "71.7", runUpIncluded: false } };
  expect(decodeSession(JSON.stringify(returning))).toEqual(returning);
  expect(() => decodeSession(JSON.stringify({ ...returning, returnDepartureId: "other" }))).toThrow();
  for (const totalUsableFuelGal of ["", "0", "-1", "201", "NaN"]) {
    expect(() => decodeSession(JSON.stringify({ ...returning, form: { ...returning.form, totalUsableFuelGal } }))).toThrow();
  }
  for (const change of [{ flightDate: "2026-02-30" }, { departureTimeJst: "24:00" }, { runUpIncluded: true }]) {
    const invalid = { ...returning, form: { ...returning.form, ...change } };
    expect(() => decodeSession(JSON.stringify(invalid)), JSON.stringify(change)).toThrow(/^Incompatible return departure$/);
  }
  const withProject = { ...returning, working: editing.working, editingRouteProjectId: editing.editingRouteProjectId };
  expect(() => decodeSession(JSON.stringify(withProject))).toThrow(/^Incompatible return departure$/);
  const longNameEditing = { ...editing, mapRouteDraft: editing.mapRouteDraft.map(point =>
    ({ ...point, name: "既存".repeat(100) })) };
  expect(decodeSession(JSON.stringify(longNameEditing))).toEqual(longNameEditing);
  expect(() => decodeSession(JSON.stringify({ ...editing, editingRouteProjectId: "other" }))).toThrow();
  expect(() => decodeSession(JSON.stringify({ ...editing, editingRouteProjectId: null }))).toThrow();
  expect(decodeSession(JSON.stringify({ ...editing, mapRouteDraft: [] })).editingRouteProjectId).toBe("project");
  for (const malformed of [
    { ...session, version: 99 }, { ...session, form: {} },
    { ...session, navLogDrafts: { a: null } }, { ...session, pendingKmz: {} },
    { ...session, projectDraft: { id: "x", sections: [] } },
    { ...session, checkPointDraft: [] }, { ...session, vorColumns: [null] },
  ]) expect(() => decodeSession(JSON.stringify(malformed))).toThrow();
});

test("failed durable hydration restores the previous runtime working copy", async () => {
  const previous = { version: 1, project: { id: "previous" }, outcome: null,
    destination_wind: null, import_result: null, import_filename: null };
  let current: unknown = previous;
  let opened = false;
  const repository = {
    list: async () => ({ projects: [], unavailable: [] }),
    read: async () => ({ id: "next", draft: { id: "next", route_nodes: [] }, lastCalculation: null }),
    open: async () => { opened = true; },
  } as unknown as LocalProjectRepository;
  const app = new LocalApplication(() => repository, () => ({
    request: async <T>(operation: string, input?: any) => {
      if (operation === "bootstrap") {
        current = input;
        if (input.project.id === "next") {
          current = null;
          throw new ApplicationError("unavailable reference", "SESSION_RECOVERY_INVALID");
        }
      }
      if (operation === "refreshSavedWork") current = input.working;
      return { ...state, workingRecovery: current } as T;
    }, dispose() {},
  }));
  await expect(app.loadProject("next")).rejects.toMatchObject({ code: "SESSION_RECOVERY_INVALID" });
  expect(current).toEqual(previous);
  expect(opened).toBe(false);
});

for (const storageFails of [false, true]) {
  test(`Local failed recalculation exposes canonical recovery with ${storageFails ? "unchanged" : "committed"} token`, async () => {
    const calls = responses();
    const project = { id: "draft", revision: 0, name: "Draft", metadata: {}, total_usable_fuel_gal: 90 };
    let recovery: any = { version: 1, project, last_calculation: { retained: true }, durableToken: "before" };
    let stored: any = { id: project.id, token: "before", draft: project, checkpoint: null, lastCalculation: recovery.last_calculation };
    const client = () => ({
      request: async <T>(operation: string, input?: any) => {
        if (operation === "bootstrap") recovery = input;
        if (operation === "updateAndRecalculate" || operation === "updateProject") {
          recovery = { ...recovery, project: { ...recovery.project, total_usable_fuel_gal: input.total_usable_fuel_gal } };
          if (operation === "updateAndRecalculate") throw new ApplicationError("catalog unavailable", "WEATHER_DISCOVERY_FAILED", { retained: true });
        }
        return structuredClone({ ...state, project: recovery.project, workingRecovery: recovery }) as T;
      }, dispose() {},
    });
    const repository = {
      list: async () => ({ projects: [], unavailable: [] }),
      read: async () => structuredClone(stored),
      write: async (record: any, expected: string) => {
        if (storageFails) throw new ApplicationError("storage failed", "LOCAL_STORAGE_FAILED");
        expect(expected).toBe(stored.token);
        stored = structuredClone(record);
      },
    } as unknown as LocalProjectRepository;
    const app = new LocalApplication(() => repository, client);
    await app.bootstrap(recovery);
    const failure = await app.updateAndRecalculate({ ...update, total_usable_fuel_gal: 72 }).catch(error => error);
    expect(failure).toBeInstanceOf(ApplicationError);
    expect(failure.code).toBe(storageFails ? "LOCAL_STORAGE_FAILED" : "WEATHER_DISCOVERY_FAILED");
    expect(calls).toEqual([]);
    expect(failure.committedState.workingRecovery.project.total_usable_fuel_gal).toBe(72);
    expect(failure.committedState.workingRecovery.last_calculation).toEqual({ retained: true });
    expect(failure.committedState.workingRecovery.durableToken).toBe(stored.token);
    if (!storageFails) {
      expect(failure.message).toBe("catalog unavailable");
      expect(failure.details).toEqual({ retained: true });
      const reloaded = new LocalApplication(() => repository, client);
      await reloaded.bootstrap(failure.committedState.workingRecovery);
      await reloaded.updateProject({ ...update, total_usable_fuel_gal: 71 });
      expect(stored.draft.total_usable_fuel_gal).toBe(71);
    }
  });
}

test("#160 ordinary failure after resetting manual wind retains the draft and last good calculation", async () => {
  const last = { retained: true };
  const section = { manual_wind_speed_kt: 20 };
  const project = { id: "route", revision: 0, metadata: {}, sections: [section] };
  const snapshot = () => structuredClone({ project, workingRecovery: { project, last_calculation: last } });
  const writes: { draft: typeof project; lastCalculation: typeof last }[] = [];
  const app = new LocalApplication(() => ({
    list: async () => ({ projects: [], unavailable: [] }),
    write: async (row: typeof writes[number]) => { writes.push(row); },
  } as unknown as LocalProjectRepository), () => ({
    async request<T>(operation: string, input?: any) {
      if (operation === "updateProject") project.sections = input.sections;
      if (operation === "calculate") throw new ApplicationError("catalog unavailable", "WEATHER_DISCOVERY_FAILED");
      return snapshot() as T;
    },
    dispose() {},
  }));
  const resetWind = { ...update, sections: [{ manual_wind_speed_kt: null }] } as UpdateProjectInput;
  await expect(app.calculate(undefined, undefined, {
    signal: new AbortController().signal, resetWind, beginCommit() {},
  })).rejects.toMatchObject({ code: "WEATHER_DISCOVERY_FAILED", committedState: {
    project: { sections: resetWind.sections }, workingRecovery: { last_calculation: last },
  } });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ draft: { sections: resetWind.sections }, lastCalculation: last });
});

test("Local route confirmation exposes committed Project after storage failure for save retry", async () => {
  const project = { id: "map-project", revision: 0, name: "Route", metadata: {} };
  let fail = true;
  let stored: any;
  let working: any = { version: 1, project, last_calculation: null };
  const repository = {
    list: async () => ({ projects: [], unavailable: [] }),
    read: async () => stored,
    write: async (record: any, expected: string | null) => {
      expect(expected).toBeNull();
      if (fail) { fail = false; throw new ApplicationError("storage failed", "LOCAL_STORAGE_FAILED"); }
      stored = record;
    },
  } as unknown as LocalProjectRepository;
  const app = new LocalApplication(() => repository, () => ({
    request: async <T>(operation: string, input?: any) => {
      if (operation === "bootstrap") working = input;
      return structuredClone({ ...state, project: working.project, workingRecovery: working }) as T;
    }, dispose() {},
  }));
  const failure = await app.confirmRoute({ ...update, candidate_kind: "map", route_use_confirmed: true }).catch(error => error);
  expect(failure.code).toBe("LOCAL_STORAGE_FAILED");
  expect(failure.details.operation).toBe("confirmRoute");
  expect(failure.committedState.workingRecovery.project.id).toBe(project.id);
  expect(failure.committedState.workingRecovery.durableToken).toBeNull();
  await app.saveProject("Recovered route");
  expect(stored.draft.id).toBe(project.id);
  expect(stored.checkpoint.name).toBe("Recovered route");
});

test("same-account new work drains prior requests, reuses one client, and can repeat", async () => {
  let release!: () => void;
  let created = 0, disposed = 0;
  const operations: string[] = [];
  const app = new LocalApplication(() => ({ list: async () => ({ projects: [], unavailable: [] }) }) as unknown as LocalProjectRepository,
    () => { created++; return {
      request: async <T>(operation: string) => {
        operations.push(operation);
        if (operation === "importRoute") await new Promise<void>(resolve => { release = resolve; });
        return state as T;
      }, dispose: () => { disposed++; },
    }; });
  await app.newWork(); // No runtime is created for untouched work.
  expect(created).toBe(0);
  const prior = app.importRoute({ filename: "old.kml", kml_text: "old" });
  const reset = app.newWork();
  const next = app.bootstrap();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(operations).toEqual(["importRoute"]);
  release();
  await Promise.all([prior, reset, next]);
  await app.newWork();
  await app.bootstrap();
  expect(operations).toEqual(["importRoute", "newWork", "bootstrap", "newWork", "bootstrap"]);
  expect([created, disposed]).toEqual([1, 0]);
  app.dispose();
  expect(disposed).toBe(1);
  await expect(app.newWork()).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
});

test("account switch interrupts a pending reset without bootstrapping prior work", async () => {
  let release!: () => void;
  const operations: string[] = [];
  const app = new LocalApplication(() => ({ list: async () => ({ projects: [], unavailable: [] }) }) as unknown as LocalProjectRepository,
    () => ({ request: async <T>(operation: string) => {
      operations.push(operation);
      if (operation === "newWork") await new Promise<void>(resolve => { release = resolve; });
      return state as T;
    }, dispose() {} }));
  await app.bootstrap();
  const reset = app.newWork();
  const queued = app.bootstrap();
  await new Promise(resolve => setTimeout(resolve, 0));
  app.dispose();
  release();
  await expect(reset).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  await expect(queued).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  expect(operations).toEqual(["bootstrap", "newWork"]);
});

test("Local rounding calculation options do not change Project inputs", async () => {
  const requests: [string, unknown][] = [];
  const app = new LocalApplication(browserPlatform.persistence.createProjectRepository, () => ({
    request: async <T>(operation: string, input?: unknown) => { requests.push([operation, input]); return state as T; }, dispose() {},
  }));
  await app.calculate(undefined, { roundingMode: true });
  await app.calculate(undefined, { roundingMode: false });
  expect(requests).toEqual([["calculate", { rounding_mode: true }], ["calculate", { rounding_mode: false }]]);
});

test("failed Local open rolls back the previous ON result and live mode", async () => {
  const previous = { version: 1, project: { id: "previous" }, outcome: { id: "rounded" }, destination_wind: null };
  let runtime = { ...state, project: previous.project, outcome: previous.outcome, workingRecovery: previous, roundingMode: true } as unknown as WebState;
  const repository = {
    list: async () => ({ projects: [], unavailable: [] }),
    read: async () => ({ id: "next", draft: { id: "next", route_nodes: [] }, lastCalculation: null }),
    open: async () => { throw new ApplicationError("open failed", "LOCAL_PROJECT_UNAVAILABLE"); },
  } as unknown as LocalProjectRepository;
  const app = new LocalApplication(() => repository, () => ({
    request: async <T>(operation: string, input?: any) => {
      if (operation === "bootstrap") runtime = { ...runtime, project: input.project, outcome: null, workingRecovery: input, roundingMode: false };
      if (operation === "refreshSavedWork") runtime = { ...runtime, project: input.working.project, outcome: input.working.outcome, workingRecovery: input.working, roundingMode: input.rounding_mode };
      return runtime as T;
    }, dispose() {},
  }));
  await expect(app.loadProject("next")).rejects.toMatchObject({ code: "LOCAL_PROJECT_UNAVAILABLE" });
  expect(await app.refreshProjects()).toMatchObject({ roundingMode: true, outcome: previous.outcome, project: previous.project });
});


test("explicit Local Save adopts the same working Project without a recovery bootstrap", async () => {
  let working: any = { version: 1, project: { id: "forecast", revision: 0, name: "Forecast", metadata: {} },
    last_calculation: { retained: true } };
  let stored: any;
  const operations: string[] = [];
  const repository = {
    list: async () => ({ projects: [], unavailable: [] }),
    read: async () => stored,
    write: async (record: any) => { stored = structuredClone(record); },
  } as unknown as LocalProjectRepository;
  const app = new LocalApplication(() => repository, () => ({
    request: async <T>(operation: string, input?: any) => {
      operations.push(operation);
      if (operation === "adoptSavedProject") working = input.working;
      if (operation === "bootstrap") working = input;
      return structuredClone({ ...state, project: working.project, workingRecovery: working }) as T;
    }, dispose() {},
  }));
  const saved = await app.saveProject("Saved forecast");
  expect(operations).toEqual(["state", "adoptSavedProject"]);
  expect(saved.project?.name).toBe("Saved forecast");
  expect(saved.project?.revision).toBe(1);
  expect(saved.workingRecovery?.last_calculation).toEqual({ retained: true });
});


test("#526 Local serializes SEA persistence and calculation without losing the saved result", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const sample = JSON.parse(readFileSync(resolve("e2e/fixtures/calculated-ftd.json"), "utf8"));
  const project = sample.project;
  const operations: string[] = [];
  const writes: string[] = [];
  const factory = new IDBFactory();
  const repository = new IndexedDbProjectRepository(async record => record, undefined, () => factory);
  const write = repository.write.bind(repository);
  repository.write = async (record, expected, latest) => {
    if (!writes.length) {
      started.resolve();
      await release.promise;
    }
    await write(record, expected, latest);
    writes.push(record.token);
  };
  const app = new LocalApplication(() => repository, () => ({
    async request<T>(operation: string) {
      operations.push(operation);
      if (operation === "calculate") expect(writes).toHaveLength(1);
      const calculated = operation === "calculate";
      const workingRecovery = { project, last_calculation: calculated ? sample : null };
      return structuredClone({ ...state, project, workingRecovery }) as T;
    },
    dispose() {},
  }));
  try {
    const sea = app.updateSea({} as Parameters<typeof app.updateSea>[0]);
    await Promise.race([started.promise, sea]);
    const calculation = app.calculate();
    release.resolve();
    const [first, result] = await Promise.all([sea, calculation]);
    expect(operations).toEqual(["updateSea", "calculate"]);
    expect(writes).toEqual([first.workingRecovery?.durableToken, result.workingRecovery?.durableToken]);
    expect(writes[1]).not.toBe(writes[0]);
    expect((await repository.read(project.id)).lastCalculation).toEqual(sample);
    await app.updateSea({} as Parameters<typeof app.updateSea>[0]);
    expect((await repository.read(project.id)).lastCalculation).toEqual(sample);
  } finally {
    release.resolve();
    app.dispose();
  }
});

test("#529 calculation and terrain updates preserve the distinction between derived data and planning edits", () => {
  const { project } = JSON.parse(readFileSync(resolve("e2e/fixtures/calculated-msm.json"), "utf8"));
  const updated = structuredClone(project);
  updated.metadata.sea = { records: {} };
  updated.metadata.ui_state.calculated_against_fingerprint = "recalculated";
  updated.selected_forecast_run_id = "next-run";
  updated.selected_forecast_model = "GSM";
  updated.updated_at = "2026-12-01T12:00:00Z";
  updated.status = "DRAFT";
  expect(sameProjectDraft(updated, project)).toBe(true);
  updated.metadata.ui_state.arrival_plan.selected_pattern_altitude_ft_msl += 100;
  expect(sameProjectDraft(updated, project)).toBe(false);
});

for (const latest of [false, true]) test(`#358 ${latest ? "Latest retains draft" : "load restores checkpoint"}, cancellation and CAS`, async () => {
  const factory = new IDBFactory();
  const repository = new IndexedDbProjectRepository(async raw => structuredClone(raw) as any, async () => {}, () => factory);
  const project: any = { id: "saved", name: "Saved", revision: 1, metadata: {}, route_nodes: [], total_usable_fuel_gal: 90 };
  const record: any = { schemaVersion: 2, id: project.id, token: "before", checkpoint: latest ? null : project,
    draft: { ...project, total_usable_fuel_gal: 76 }, lastCalculation: { outcome: { provenance: "retained" } }, updatedAt: "before" };
  await repository.write(record, null, latest);
  let working: any = { version: 1, project: record.draft, last_calculation: record.lastCalculation };
  const app = new LocalApplication(() => repository, () => ({
    request: async <T>(operation: string, input?: any) => {
      if (operation === "bootstrap") working = structuredClone(input);
      if (operation === "refreshSavedWork") working = input.working;
      return { ...state, project: working.project, workingRecovery: structuredClone(working) } as T;
    }, dispose() {},
  }));
  let changes: boolean | undefined;
  expect(await app.loadProject(project.id, { confirmDiscard: (_target, dirty) => { changes = dirty; return false; } })).toBeNull();
  expect(changes).toBe(!latest);
  expect(await repository.read(project.id)).toEqual(record);
  expect(working.project).toEqual(record.draft);
  if (!latest) {
    const resolved = await app.loadProject(project.id, { restoreDraft: true });
    expect(resolved?.project?.total_usable_fuel_gal).toBe(76);
    expect(await repository.read(project.id)).toEqual(record);
  }
  const loaded = await app.loadProject(project.id);
  expect(loaded?.project?.total_usable_fuel_gal).toBe(latest ? 76 : 90);
  const restored = await repository.read(project.id);
  expect(restored.draft).toEqual(latest ? record.draft : record.checkpoint);
  expect(restored.lastCalculation).toEqual(record.lastCalculation);
  expect(loaded?.workingRecovery?.durableToken).toBe(restored.token);
  if (!latest) expect(restored.token).not.toBe(record.token);
  await app.loadProject(project.id, { confirmDiscard: (_target, dirty) => { expect(dirty).toBe(false); return true; } });
  // A different tab writes after the confirmed read, before the atomic open.
  const originalOpen = repository.open.bind(repository);
  const newer = { ...restored, token: "other-tab", draft: { ...restored.draft, total_usable_fuel_gal: 65 } };
  repository.open = async (next, expected) => {
    await repository.write(newer, restored.token, false);
    await originalOpen(next, expected);
  };
  await expect(app.loadProject(project.id)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  expect(await repository.read(project.id)).toEqual(newer);
  expect(working.project).toEqual(restored.draft);
});


for (const selectedMode of [false, true]) {
  test(`#477 Legacy reconnect preserves the working rounding choice ${selectedMode}`, async () => {
    const urls: string[] = [];
    let unauthorized = true;
    globalThis.fetch = async input => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith("/api/application-session")) {
        return new Response(JSON.stringify({ token: "test-session", state: {
          ...state, workingRecovery: {}, roundingMode: selectedMode,
        } }));
      }
      if (unauthorized) { unauthorized = false; return new Response("", { status: 401 }); }
      return new Response(JSON.stringify({ ...state, workingRecovery: {}, roundingMode: selectedMode }));
    };
    const app = new LegacyApplication();
    await app.bootstrap();
    const refreshed = await app.saveProject("rounding-test");
    expect(refreshed.roundingMode).toBe(selectedMode);
    expect(urls.filter(url => url.startsWith("/api/application-session"))).toEqual([
      "/api/application-session", `/api/application-session?rounding_mode=${selectedMode}`,
    ]);
  });
}

for (const account of [false, true]) test(`#540 unrelated validation cannot delay edits, SEA, save, calculate or export (account=${account})`, async () => {
  const factory = new IDBFactory();
  const project = { id: crypto.randomUUID(), name: "route", revision: 0, status: "DRAFT",
    metadata: { project_name_auto: true, project_name_generated: "route" } } as any;
  const other = { ...project, id: crypto.randomUUID(), name: "other", updated_at: "2020-01-01T00:00:00Z" };
  let holdOther = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const app = new LocalApplication(validate => account
    ? new AccountProjectRepository(validate, { account_id: "account", assertActive() {}, onClose: () => () => {} },
      "device", async record => record, () => factory)
    : new IndexedDbProjectRepository(validate, undefined, () => factory), () => ({
    async request<T>(operation: string, input?: any) {
      if (operation === "prepareProjectImport") return { projects: [other], invalid: 0 } as T;
      if (operation === "validateRecord") {
        if (holdOther && input.id === other.id) await held;
        return input as T;
      }
      if (operation === "adoptSavedProject") Object.assign(project, input.working.project);
      if (operation === "exportProject") return input.checkpoint.name as T;
      return { ...state, project, workingRecovery: { project } } as T;
    }, dispose() {},
  }));
  try {
    await app.importProject("other");
    holdOther = true;
    await app.updateProject({} as UpdateProjectInput);
    const updates = Array.from({ length: 24 }, () => app.updateSea({} as Parameters<typeof app.updateSea>[0]));
    const saved = await app.saveProject("named");
    expect(saved.savedProjects.map(row => row.name)).toEqual(["named", "other"]);
    expect((await app.calculate()).project?.name).toBe("named");
    expect(await app.exportProject([project.id])).toBe("named");
    await Promise.all(updates);
  } finally { release(); app.dispose(); }
});

test("#319 imports add independent saved Projects without opening or replacing current work", async () => {
  const { randomUUID } = await import("node:crypto");
  const factory = new IDBFactory();
  const current = { id: randomUUID(), metadata: {}, name: "same", revision: 0, status: "DRAFT", updated_at: new Date().toISOString() } as any;
  let fail = false;
  const operations: string[] = [];
  const app = new LocalApplication(validate => new IndexedDbProjectRepository(validate, async () => {}, () => factory), () => ({
    request: async <T>(operation: string, input?: any) => {
      operations.push(operation);
      if (operation === "prepareProjectImport") {
        if (input.text === "invalid") throw new ApplicationError("invalid file", "PROJECT_JSON_INVALID");
        return { projects: [{ ...current, id: randomUUID(), pilot_name: input.text }], invalid: 0 } as T;
      }
      if (operation === "validateRecord") {
        if (fail && input.draft.pilot_name === "different") throw new ApplicationError("storage failed", "LOCAL_STORAGE_FAILED");
        return input as T;
      }
      if (operation === "projectInputFingerprint") return input.checkpoint.pilot_name as T;
      if (operation === "exportProject") return 'input-only' as T;
      return { ...state, project: current, workingRecovery: { project: current, outcome: null } } as T;
    }, dispose() {},
  }));
  await app.saveProject("same");
  const before = await app.refreshProjects();
  const first = await app.importProject("file");
  const second = await app.importProject("file");
  expect(first.project!.id).toBe(current.id);
  expect(second.project!.id).toBe(current.id);
  expect(second.duplicate).toBe(1);
  expect(second.savedProjects.map(row => row.name).sort()).toEqual(["same", "same (2)"]);
  expect(new Set(second.savedProjects.map(row => row.id)).size).toBe(2);
  expect(second.savedProjects.every(row => row.kind === "SAVED")).toBe(true);
  await expect(app.importProject("invalid")).rejects.toMatchObject({ code: "PROJECT_JSON_INVALID" });
  fail = true;
  await expect(app.importProject("different")).rejects.toMatchObject({ code: "LOCAL_STORAGE_FAILED" });
  fail = false;
  expect((await app.refreshProjects()).savedProjects).toEqual(second.savedProjects);
  expect(second.savedProjects.find(row => row.id === current.id)).toEqual(before.savedProjects[0]);
  expect(await app.exportProject([current.id])).toBe("input-only");
  expect(operations).not.toContain("bootstrap");
  app.dispose();
});

test("#319 imported Project belongs to the receiving Account repository and its new sync revision", async () => {
  const { AccountProjectRepository } = await import("../src/accountProjectRepository");
  const factory = new IDBFactory();
  let repository!: InstanceType<typeof AccountProjectRepository>;
  const project = { id: crypto.randomUUID(), name: "received", revision: 0, status: "DRAFT",
    updated_at: new Date().toISOString(), metadata: {} } as any;
  const app = new LocalApplication(validate => {
    repository = new AccountProjectRepository(validate,
      { account_id: "receiver", assertActive() {}, onClose: () => () => {} }, "receiving-device",
      async record => record, () => factory);
    return repository;
  }, () => ({
    request: async <T>(operation: string, input?: unknown) => {
      if (operation === "prepareProjectImport") return { projects: [project], invalid: 0 } as T;
      if (operation === "validateRecord") return input as T;
      return { ...state } as T;
    }, dispose() {},
  }));
  let commits = 0;
  repository.onCommit = () => { commits++; };
  await app.importProject("validated inputs");
  expect(commits).toBe(1);
  const pending = (await repository.pending()).flat();
  expect(pending).toHaveLength(1);
  expect(pending[0].expectedVersion).toBeNull();
  expect(pending[0].value.revision).toBe(1);
  expect(pending[0].value.record!.draft.revision).toBe(0);
  expect(pending[0].value.record!.lastCalculation).toBeNull();
  const anonymous = new IndexedDbProjectRepository(async raw => raw as any, async () => {}, () => factory);
  expect((await anonymous.list()).projects).toEqual([]);
  app.dispose();
});

for (const account of [false, true]) for (const failure of [null, "PROJECT_REVISION_CONFLICT", "LOCAL_STORAGE_FAILED"] as const) {
  test(`VREP explicit open commits the prepared record atomically (${account ? "account" : "anonymous"}, ${failure ?? "success"})`, async () => {
    const factory = new IDBFactory();
    const validate = async (raw: unknown) => structuredClone(raw) as any;
    const repository = account ? new AccountProjectRepository(validate, {
      account_id: "vrep-test", assertActive() {}, onClose() { return () => {}; },
    }, "device", async record => record, () => factory)
      : new IndexedDbProjectRepository(validate, async () => {}, () => factory);
    const project: any = { id: "legacy-vrep", name: "Saved", revision: 1, metadata: {},
      route_nodes: [{ id: "point", latitude_deg: 31, reference_snapshot: { source: { filename: "legacy.pdf" } } }] };
    const original: any = { schemaVersion: 2, id: project.id, token: "original", draft: project,
      checkpoint: structuredClone(project), lastCalculation: { outcome: { original: true } }, updatedAt: "old" };
    await repository.write(original, null, false);
    let working: any = { version: 1, project: { id: "previous" }, outcome: { retained: true } };
    const previous = structuredClone(working);
    const prepared = structuredClone(original);
    prepared.token = "upgraded";
    for (const key of ["draft", "checkpoint"] as const) prepared[key].route_nodes[0] = {
      ...prepared[key].route_nodes[0], latitude_deg: 31.001,
      reference_snapshot: { source: { format: "AIP_SHAPEFILE" } },
    };
    const operations: string[] = [];
    const app = new LocalApplication(() => repository, () => ({
      request: async <T>(operation: string, input?: any) => {
        operations.push(operation);
        if (operation === "prepareReferenceUpdate") return structuredClone(prepared) as T;
        if (operation === "bootstrap") working = structuredClone(input);
        if (operation === "refreshSavedWork") working = input.working;
        return { ...state, project: working.project, workingRecovery: structuredClone(working), roundingMode: true } as T;
      }, dispose() {},
    }));
    expect(await app.loadProject(project.id, { confirmDiscard: () => false })).toBeNull();
    expect(operations).not.toContain("prepareReferenceUpdate");
    expect(await repository.read(project.id)).toEqual(original);
    const open = repository.open.bind(repository);
    repository.open = async (record, expected) => {
      expect(record).toEqual(prepared);
      expect(expected).toBe("original");
      if (failure) throw new ApplicationError("write rejected", failure);
      await open(record, expected);
    };
    if (failure) {
      await expect(app.loadProject(project.id)).rejects.toMatchObject({ code: failure });
      expect(await repository.read(project.id)).toEqual(original);
      expect(working).toEqual(previous);
    } else {
      const opened = await app.loadProject(project.id);
      expect(opened?.project).toEqual(prepared.draft);
      expect(opened?.workingRecovery?.durableToken).toBe("upgraded");
      expect(await repository.read(project.id)).toEqual(prepared);
      expect(prepared.lastCalculation).toEqual(original.lastCalculation);
      if (repository instanceof AccountProjectRepository) {
        const pending = (await repository.pending()).flat();
        expect(pending).toHaveLength(1);
        expect(pending[0]!.value.record).toEqual(prepared);
      }
      operations.length = 0;
      repository.open = open;
      await app.loadProject(project.id);
      expect(operations).not.toContain("prepareReferenceUpdate");
    }
  });
}

test("#621 a remaining unreadable item has its own warning after retrieval", async () => {
  const issues = [
    { id: "target", name: "試用A", canRetrieve: true },
    { id: "protected", name: "試用B", canRetrieve: false },
  ];
  const repository = { list: async () => ({ projects: [], tokens: {},
    unavailable: issues.map(item => item.id), issues: [...issues] }) } as LocalProjectRepository;
  const app = new LocalApplication(() => repository, () => ({
    request: async <T>() => ({ ...state }) as T, dispose() {},
  }));
  expect((await app.refreshProjects()).unavailableProjects).toHaveLength(2);
  issues.shift();
  const refreshed = await app.refreshProjects();
  expect(refreshed.unavailableProjects).toEqual([{ id: "protected", name: "試用B", canRetrieve: false }]);
  expect(refreshed.storageWarning).toBeUndefined();
});

for (const signedIn of [false, true]) test(`#320 import_shared_plan_saves_inputs_only_without_forecast_fetch (${signedIn})`, async () => {
  const { readShare, importShare } = await import("../src/projectShare");
  const factory = new IDBFactory();
  const key = "x".repeat(43);
  const original = { format: "navmate.project", version: 1,
    inputs: { name: "synthetic", route_nodes: [], visual_references: [] } };
  const snapshot = { format: "navmate.share", version: 1, project: original,
    calculation: { display_rows: [{}], selected_forecast_run_id: "synthetic" } };
  let available = true;
  globalThis.fetch = async (url, init) => {
    expect(url).toBe("/project-share");
    expect(init?.cache).toBe("no-store");
    expect(init?.credentials).toBe("omit");
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({ action: expect.stringMatching(/^(read|check)$/), key });
    return available ? Response.json(body.action === "read" ? snapshot : {}) : new Response(null, { status: 404 });
  };
  let repo!: IndexedDbProjectRepository | AccountProjectRepository;
  let revokeDuringValidation = true;
  const app = new LocalApplication(validate => {
    repo = signedIn ? new AccountProjectRepository(validate,
      { account_id: "receiver", assertActive() {}, onClose: () => () => {} }, "receiving-device",
      async record => record, () => factory)
      : new IndexedDbProjectRepository(validate, async () => {}, () => factory);
    return repo;
  }, () => ({
    async request<T>(operation: string, input?: any) {
      if (operation === "prepareProjectImport") {
        expect(JSON.parse(input.text)).toEqual(original);
        if (revokeDuringValidation) available = false;
        return { projects: [{ ...original.inputs, metadata: {}, revision: 0, id: crypto.randomUUID(),
          updated_at: new Date().toISOString() }], invalid: 0 } as T;
      }
      if (operation === "validateRecord") return input as T;
      if (operation === "projectInputFingerprint") return "input" as T;
      expect(operation).toBe("state");
      return { ...state } as T;
    }, dispose() {},
  }));
  try {
    const view = await readShare(key);
    expect(view.calculation.selected_forecast_run_id).toBe("synthetic");
    await expect(importShare(key, app, view)).rejects.toThrow();
    expect((await repo.list()).projects).toHaveLength(0);
    available = true;
    revokeDuringValidation = false;
    const result = await importShare(key, app, view);
    expect(result.added).toBe(1);
    expect(result.start?.project?.id).toBe(result.savedProjects[0]!.id);
    const second = await importShare(key, app, view);
    expect(second.start?.project?.id).not.toBe(result.start?.project?.id);
    expect(second.savedProjects).toHaveLength(2);
    expect((await app.importProject(JSON.stringify(original))).duplicate).toBe(1);
    available = false;
    await expect(importShare(key, app, view)).rejects.toThrow();
    const stored = await repo.read(result.savedProjects[0]!.id);
    expect(stored.lastCalculation).toBeNull();
    expect(stored.draft.revision).toBe(0);
    if (repo instanceof AccountProjectRepository) {
      const pending = (await repo.pending()).flat();
      expect(pending).toHaveLength(2);
      expect(pending[0].expectedVersion).toBeNull();
    }
  } finally { app.dispose(); }
});

test("operation errors are independently recoverable without restarting unrelated notifications", () => {
  let errors: Record<string, string> = {};
  const messages = ["import-validation", "new", "external-link", "sea-save"];
  for (const key of messages) errors = updateOperationError(errors, key, key + " failed");
  expect(updateOperationError(errors, "new", "new failed")).toBe(errors);
  expect(updateOperationError(errors, "unknown", null)).toBe(errors);
  let toast = advanceNotification({ text: null, revision: 0 }, errors["new"]!);
  const unchanged = toast;
  errors = updateOperationError(errors, "import-validation", null);
  expect(errors).toEqual({ new: "new failed", "external-link": "external-link failed", "sea-save": "sea-save failed" });
  toast = advanceNotification(toast, text => clearMatchingNotification(text, "import-validation failed"));
  expect(toast).toBe(unchanged);
  toast = advanceNotification(toast, errors["external-link"]!);
  errors = updateOperationError(errors, "external-link", null);
  toast = advanceNotification(toast, text => clearMatchingNotification(text, "external-link failed"));
  expect(toast.text).toBeNull();
  expect(errors).toEqual({ new: "new failed", "sea-save": "sea-save failed" });
  toast = advanceNotification(toast, errors["new"]!);
  const revision = toast.revision;
  expect(advanceNotification(toast, errors["new"]!).revision).toBe(revision + 1);
  errors = updateOperationError(errors, "sea-save", null);
  expect(advanceNotification(toast, text => clearMatchingNotification(text, "sea-save failed"))).toBe(toast);
  expect(errors).toEqual({ new: "new failed" });
});
