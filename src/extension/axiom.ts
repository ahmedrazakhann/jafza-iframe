// Ships a run's log events (src/agent/run-log.ts) to the developer's own Axiom dataset, for debugging runs.
// It exists only in a developer build made from a checkout that has an `axiom.json` file (wxt.config.ts reads it at build
// time); a released build has no config, so nothing is sent. Events are batched, and a failure never reaches the run.
import type { LogEvent } from '@src/agent/run-log';

export interface AxiomConfig {
  /** The ingest endpoint of the dataset on the edge domain. */
  url: string;
  dataset: string;
  /** An ingest-only API token: it is inside the build, so it must be one that can do nothing else. */
  token: string;
}

/** Set by the build (vite `define`) when axiom.json is present. */
declare const __AXIOM__: AxiomConfig | undefined;

/** The build's Axiom config, or null when the build has none. */
export function axiomConfig(): AxiomConfig | null {
  return typeof __AXIOM__ === 'undefined' || !__AXIOM__ ? null : __AXIOM__;
}

export interface ShipperOptions {
  /** Events wait this long for company before they are sent. */
  flushMs?: number;
  /** A request holds at most this many events... */
  maxBatch?: number;
  /** ...and about this many characters of JSON. */
  maxChars?: number;
  /** Past this many waiting events the oldest are dropped. */
  maxBuffer?: number;
}

export class AxiomShipper {
  readonly #fetch: typeof fetch;
  readonly #options: Required<ShipperOptions>;
  #buffer: LogEvent[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #sending: Promise<void> = Promise.resolve();
  #warned = false;

  constructor(
    readonly config: AxiomConfig,
    fetchFn?: typeof fetch,
    options: ShipperOptions = {},
  ) {
    this.#fetch = fetchFn ?? ((input, init) => fetch(input, init));
    this.#options = { flushMs: 2_000, maxBatch: 100, maxChars: 900_000, maxBuffer: 2_000, ...options };
  }

  /** Adds an event. The end of a run sends at once; others wait for company or the timer. */
  push(event: LogEvent): void {
    const version = globalThis.chrome?.runtime?.getManifest?.().version;
    this.#buffer.push({ service: 'twenty-extension', ...(version ? { version } : {}), ...event });
    if (this.#buffer.length > this.#options.maxBuffer)
      this.#buffer.splice(0, this.#buffer.length - this.#options.maxBuffer);
    if (event.kind === 'run_end' || this.#buffer.length >= this.#options.maxBatch) {
      void this.flush();
      return;
    }
    this.#timer ??= setTimeout(() => void this.flush(), this.#options.flushMs);
  }

  /** Sends what is waiting, in order, one request after another; resolves when they are done. */
  flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const events = this.#buffer;
    this.#buffer = [];
    if (events.length) this.#sending = this.#sending.then(() => this.#send(events));
    return this.#sending;
  }

  async #send(events: LogEvent[]): Promise<void> {
    // Requests are cut by event count and by size.
    const batches: LogEvent[][] = [];
    let current: LogEvent[] = [];
    let chars = 0;
    for (const event of events) {
      const size = JSON.stringify(event).length;
      if (current.length && (current.length >= this.#options.maxBatch || chars + size > this.#options.maxChars)) {
        batches.push(current);
        current = [];
        chars = 0;
      }
      current.push(event);
      chars += size;
    }
    if (current.length) batches.push(current);
    for (const batch of batches) {
      try {
        const response = await this.#fetch(this.config.url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.config.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(batch),
        });
        if (!response.ok) this.#warn(`HTTP ${response.status}`);
      } catch (error) {
        this.#warn(error instanceof Error ? error.message : String(error));
      }
    }
  }

  /** One warning per shipper: the log is a debugging aid, and a broken one must not flood the console. */
  #warn(reason: string): void {
    if (this.#warned) return;
    this.#warned = true;
    console.warn(`[axiom] sending run logs failed (${reason}); later failures are not repeated`);
  }
}
