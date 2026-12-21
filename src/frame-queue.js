/**
 * Bounded, timestamp-aware, backpressured queue for decoded WebCodecs VideoFrames.
 *
 * Guarantees:
 * - Enforces a strict maximum number of buffered frames (maxSize).
 * - Blocks producers via async backpressure when full (unless cancelled).
 * - Inserts items in ascending timestamp order and tracks ordering stats.
 * - Explicitly closes every VideoFrame on release, cancel, or close so GPU/RAM
 *   surfaces are never leaked.
 */
export class BoundedFrameQueue {
  constructor(maxSize = 4) {
    if (!Number.isInteger(maxSize) || maxSize < 1) {
      throw new Error(`BoundedFrameQueue maxSize must be a positive integer, got ${maxSize}.`);
    }
    this.maxSize = maxSize;
    this.items = [];
    this.closed = false; // No more frames will be produced.
    this.cancelled = false;
    this.spaceWaiters = [];
    this.itemWaiters = [];

    this.peakSize = 0;
    this.enqueuedCount = 0;
    this.dequeuedCount = 0;
    this.closedFrameCount = 0;
    this.reorderedCount = 0;
    this.backpressureWaits = 0;
  }

  get size() {
    return this.items.length;
  }

  getStats() {
    return {
      maxSize: this.maxSize,
      currentSize: this.items.length,
      peakSize: this.peakSize,
      enqueuedCount: this.enqueuedCount,
      dequeuedCount: this.dequeuedCount,
      closedFrameCount: this.closedFrameCount,
      reorderedCount: this.reorderedCount,
      backpressureWaits: this.backpressureWaits,
      cancelled: this.cancelled,
      closed: this.closed,
    };
  }

  /**
   * Release a dequeued frame item safely and idempotently.
   */
  release(item) {
    if (!item || item.released) return;
    item.released = true;
    try {
      item.frame?.close?.();
    } catch {
      // Frame may already be closed by the browser on decoder reset/error.
    }
    this.closedFrameCount += 1;
  }

  _wakeSpaceWaiters() {
    while (this.spaceWaiters.length > 0 && (this.items.length < this.maxSize || this.closed || this.cancelled)) {
      const resolve = this.spaceWaiters.shift();
      resolve();
    }
  }

  _wakeItemWaiters() {
    while (this.itemWaiters.length > 0 && (this.items.length > 0 || this.closed || this.cancelled)) {
      const resolve = this.itemWaiters.shift();
      resolve();
    }
  }

  _insertSorted(item) {
    let idx = this.items.length;
    while (idx > 0 && this.items[idx - 1].timestamp > item.timestamp) {
      idx -= 1;
    }
    if (idx < this.items.length) {
      this.reorderedCount += 1;
    }
    this.items.splice(idx, 0, item);
    if (this.items.length > this.peakSize) {
      this.peakSize = this.items.length;
    }
  }

  /**
   * Enqueue a VideoFrame with timestamp metadata, waiting if the queue is full.
   * Returns true if accepted, false if the queue was cancelled/closed (in which
   * case the frame is closed immediately).
   */
  async enqueue(frame, { timestamp, duration = null, decodeIndex = null } = {}) {
    const item = {
      frame,
      timestamp: typeof timestamp === 'number' ? timestamp : frame.timestamp,
      duration: typeof duration === 'number' ? duration : frame.duration ?? null,
      decodeIndex,
      released: false,
    };

    while (this.items.length >= this.maxSize && !this.closed && !this.cancelled) {
      this.backpressureWaits += 1;
      await new Promise((resolve) => this.spaceWaiters.push(resolve));
    }

    if (this.closed || this.cancelled) {
      this.release(item);
      return false;
    }

    this._insertSorted(item);
    this.enqueuedCount += 1;
    this._wakeItemWaiters();
    return true;
  }

  /**
   * Dequeue the earliest-timestamp frame. Returns null once closed/cancelled
   * and drained.
   */
  async dequeue() {
    while (this.items.length === 0 && !this.closed && !this.cancelled) {
      await new Promise((resolve) => this.itemWaiters.push(resolve));
    }

    if (this.cancelled || this.items.length === 0) {
      return null;
    }

    const item = this.items.shift();
    this.dequeuedCount += 1;
    this._wakeSpaceWaiters();
    return item;
  }

  /**
   * Signal end-of-stream; consumer drains remaining frames then receives null.
   */
  finish() {
    this.closed = true;
    this._wakeSpaceWaiters();
    this._wakeItemWaiters();
  }

  /**
   * Immediately cancel processing, wake all waiters, and close every queued VideoFrame.
   */
  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.closed = true;
    while (this.items.length > 0) {
      const item = this.items.shift();
      this.release(item);
    }
    this._wakeSpaceWaiters();
    this._wakeItemWaiters();
  }
}
