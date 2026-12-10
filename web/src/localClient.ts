import { ApplicationError } from "./application";
import type { ApplicationErrorDetails } from "./application";
import { wrap } from "comlink";
import type { LocalCalculationPhase, LocalWorker } from "./local.worker";
import { startupStages, type StartupProgress } from "./startupProgress";

export class LocalClient {
  private worker = new Worker(new URL("./local.worker.ts", import.meta.url), { type: "module" });
  private remote = wrap<LocalWorker>(this.worker);
  private failed: Promise<never>;
  private terminalError: Error | undefined;
  private fail!: (error: Error) => void;
  private nextCalculationId = 0;
  private onStartup?: (progress: StartupProgress) => void;

  constructor() {
    this.worker.addEventListener("message", (event: MessageEvent) => {
      const value = event.data;
      if (!this.terminalError && value?.type === "startup-progress"
        && startupStages.includes(value.stage) && Number.isFinite(value.percent)
        && value.percent >= 0 && value.percent <= 100) {
        this.onStartup?.({ stage: value.stage, percent: value.percent });
      }
    });
    this.failed = new Promise((_, reject) => {
      this.fail = (error) => {
        this.terminalError = error;
        this.worker.terminate();
        reject(error);
      };
      this.worker.addEventListener("error", (event) => this.fail(new Error(event.message || "端末内の処理に失敗しました。ページを再読み込みしてください。")));
      this.worker.addEventListener("messageerror", () => this.fail(new Error("端末内計算処理との通信に失敗しました。ページを再読み込みしてください。")));
    });
    void this.failed.catch(() => undefined);
  }

  async request<T>(path: string, body?: unknown, onStartup?: (progress: StartupProgress) => void,
    onCalculationPhase?: (phase: LocalCalculationPhase, percent: number) => void, signal?: AbortSignal): Promise<T> {
    if (this.terminalError) throw this.terminalError;
    signal?.throwIfAborted();
    const calculationId = signal ? ++this.nextCalculationId : undefined;
    const cancel = () => {
      if (calculationId !== undefined) void this.remote.cancelCalculation(calculationId).catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    this.onStartup = onStartup;
    // LocalApplication serializes requests. Observe phases only while this request is active.
    const receivePhase = ({ data }: MessageEvent) => {
      if (!this.terminalError && data?.type === "calculation-phase"
        && (data.phase === "weather" || data.phase === "calculation")) onCalculationPhase?.(data.phase, data.percent);
    };
    if (onCalculationPhase) this.worker.addEventListener("message", receivePhase);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const json = await Promise.race([
        this.remote.request(path, body, calculationId),
        this.failed,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error("端末内の処理がタイムアウトしました。画面を再読み込みしてください。");
            this.fail(error);
            reject(error);
          }, 10 * 60_000);
        }),
      ]);
      const payload = JSON.parse(json) as T | {
        error: { code: string; message: string; details?: ApplicationErrorDetails };
      };
      if (payload && typeof payload === "object" && "error" in payload) {
        const { code, message, details } = payload.error;
        const suffix = `（エラーコード: ${code}）`;
        const showCode = code.startsWith("WEATHER_") || code === "FORECAST_RUN_OUT_OF_COVERAGE";
        throw new ApplicationError(showCode && !message.endsWith(suffix) ? message + suffix : message, code, details);
      }
      return payload as T;
    } finally {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timer);
      if (onCalculationPhase) this.worker.removeEventListener("message", receivePhase);
    }
  }

  private wxRequestId = 0;
  async getWxProfile(input: import("./wxForecast").WxForecastInput, signal?: AbortSignal): Promise<import("./wxForecast").WxForecastResult> {
    return this.wxRequest(input, signal);
  }

  getWxMoisture(input: import("./wxForecast").WxMoistureInput, signal?: AbortSignal): Promise<import("./wxForecast").WxMoistureResult> {
    return this.wxRequest(input, signal);
  }

  private async wxRequest<T>(input: import("./wxForecast").WxForecastInput | import("./wxForecast").WxMoistureInput, signal?: AbortSignal): Promise<T> {
    if (this.terminalError) throw this.terminalError;
    // A failed ancillary query must not terminate NAV LOG's worker.
    signal?.throwIfAborted();
    const id = ++this.wxRequestId;
    const cancel = () => { void this.remote.cancelWxProfile(id).catch(() => undefined); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const response = await Promise.race([this.remote.getWxProfile(input, id), this.failed]);
      return JSON.parse(response) as T;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  dispose() {
    this.fail(new Error("Local session was reset."));
  }
}
