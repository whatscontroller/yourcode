export type Listener<T> = (value: T) => void;

export class Bus<T> {
  private listeners = new Set<Listener<T>>();

  subscribe(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(value: T): void {
    for (const listener of this.listeners) {
      try {
        listener(value);
      } catch {
        // a broken client must never break the agent loop
      }
    }
  }

  get size(): number {
    return this.listeners.size;
  }
}

export class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T) => void;
  reject!: (error: unknown) => void;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export class Throttle {
  private last = 0;
  private timer: NodeJS.Timeout | undefined;
  constructor(private readonly interval = 40) {}

  run(fn: () => void): void {
    const now = Date.now();
    const remaining = this.interval - (now - this.last);
    if (remaining <= 0) {
      this.last = now;
      fn();
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.last = Date.now();
      fn();
    }, remaining);
  }

  flush(fn: () => void): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.last = Date.now();
    fn();
  }
}
