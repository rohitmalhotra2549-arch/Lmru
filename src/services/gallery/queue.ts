/**
 * A bounded work queue (P27).
 *
 * The scanner processes one page at a time and never holds more than one page of
 * metadata in memory, so the queue's job is not throughput — it is **control**:
 * a job that throws is retried a fixed number of times, a cancelled queue stops
 * at the next boundary, and no two jobs for the same media id can be active at
 * once (which is how a re-queued item would otherwise be processed twice).
 */

export interface QueueJob<T> {
  /** Stable key; a second job with the same key replaces nothing and is dropped. */
  key: string;
  run: () => Promise<T>;
}

export interface QueueOptions {
  /** Extra attempts after the first failure. 0 means "no retry". */
  retries?: number;
  /** Called for every failure, including ones that will be retried. */
  onError?: (key: string, error: unknown, attempt: number) => void;
}

export interface QueueStats {
  succeeded: number;
  failed: number;
  retried: number;
  skippedDuplicates: number;
  cancelled: boolean;
}

export class GalleryQueue {
  private readonly retries: number;
  private readonly onError?: QueueOptions['onError'];
  private readonly seen = new Set<string>();
  private running = false;
  private cancelled = false;
  private stats: QueueStats = {
    succeeded: 0,
    failed: 0,
    retried: 0,
    skippedDuplicates: 0,
    cancelled: false,
  };

  constructor(options: QueueOptions = {}) {
    this.retries = Math.max(0, options.retries ?? 1);
    this.onError = options.onError;
  }

  /** Refuse a job whose key is already queued or done. Returns whether it was added. */
  accept<T>(job: QueueJob<T>): boolean {
    if (this.seen.has(job.key)) {
      this.stats.skippedDuplicates += 1;
      return false;
    }
    this.seen.add(job.key);
    return true;
  }

  /** Run jobs in order until the list is exhausted or the queue is cancelled. */
  async run<T>(jobs: Array<QueueJob<T>>): Promise<QueueStats> {
    this.running = true;
    for (const job of jobs) {
      if (this.cancelled) break;
      if (!this.accept(job)) continue;
      let attempt = 0;
      for (;;) {
        try {
          await job.run();
          this.stats.succeeded += 1;
          break;
        } catch (error) {
          this.onError?.(job.key, error, attempt);
          if (attempt >= this.retries) {
            this.stats.failed += 1;
            break;
          }
          attempt += 1;
          this.stats.retried += 1;
        }
      }
    }
    this.running = false;
    this.stats.cancelled = this.cancelled;
    return { ...this.stats };
  }

  /** Stop at the next job boundary. A running job is not interrupted mid-write. */
  cancel(): void {
    this.cancelled = true;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  /** Forget which keys have been seen, so a later scan can process them again. */
  reset(): void {
    this.seen.clear();
    this.stats = { succeeded: 0, failed: 0, retried: 0, skippedDuplicates: 0, cancelled: false };
    this.cancelled = false;
  }
}
