import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { HandTracker } from './HandTracker';
import { WorkerInMessage, WorkerOutMessage } from './handLandmarker.worker';

// Mock Web Worker implementation for deterministic lifecycle testing
class MockWorker {
  public onmessage: ((event: MessageEvent<WorkerOutMessage>) => void) | null = null;
  public onerror: ((event: any) => void) | null = null;
  public messagesReceived: WorkerInMessage[] = [];
  public isTerminated = false;
  private listeners: Map<string, Set<(event: any) => void>> = new Map();

  public postMessage(data: WorkerInMessage, _transfer?: any[]): void {
    this.messagesReceived.push(data);
  }

  public addEventListener(type: string, listener: (event: any) => void): void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(listener);
  }

  public removeEventListener(type: string, listener: (event: any) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public terminate(): void {
    this.isTerminated = true;
  }

  public emitMessage(data: WorkerOutMessage): void {
    const event = { data } as MessageEvent<WorkerOutMessage>;
    if (this.onmessage) {
      this.onmessage(event);
    }
    this.listeners.get('message')?.forEach((l) => l(event));
  }

  public emitError(error: any): void {
    if (this.onerror) {
      this.onerror(error);
    }
    this.listeners.get('error')?.forEach((l) => l(error));
  }
}

// Polyfill ImageBitmap and Video element for Node/Vitest environment
if (typeof globalThis.createImageBitmap === 'undefined') {
  globalThis.createImageBitmap = (async () => ({
    width: 640,
    height: 480,
    close: () => {}
  })) as any;
}

const createMockVideo = (time = 1.0) => {
  return {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    currentTime: time
  } as unknown as HTMLVideoElement;
};

describe('HandTracker Worker Lifecycle & Reliability Protocols', () => {
  let createdWorkers: MockWorker[] = [];

  const createWorkerFactory = () => {
    return () => {
      const worker = new MockWorker();
      createdWorkers.push(worker);
      return worker as unknown as Worker;
    };
  };

  beforeEach(() => {
    createdWorkers = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('1. Handles initialization timeout and marks tracker not ready', async () => {
    const tracker = new HandTracker({
      watchdogConfig: { initTimeoutMs: 50 },
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    expect(createdWorkers.length).toBe(1);

    // Fast-forward past initialization timeout
    vi.advanceTimersByTime(60);

    const result = await initPromise;
    expect(result).toBe(false);
    expect(tracker.getReady()).toBe(false);
    expect(tracker.getTelemetry().totalTimeouts).toBe(1);
  });

  it('2. Enforces explicit session acknowledgement before enabling frame submission', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];

    // Worker signals init_done
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: tracker.getWorkerGeneration(),
      sessionId: tracker.getCurrentSessionId(),
      success: true,
      delegate: 'GPU'
    });

    await initPromise;

    // Tracker should have sent activate_session, but is NOT ready for frames until acknowledged
    expect(worker.messagesReceived.some((m) => m.type === 'activate_session')).toBe(true);
    expect(tracker.getReady()).toBe(false);

    // Worker acknowledges session activation
    worker.emitMessage({
      type: 'session_ready',
      workerGeneration: tracker.getWorkerGeneration(),
      sessionId: tracker.getCurrentSessionId()
    });

    // Now tracker is ready
    expect(tracker.getReady()).toBe(true);
  });

  it('3. Triggers provisional 5000ms cold-start watchdog timeout and initiates recovery on first inference stall', async () => {
    const tracker = new HandTracker({
      watchdogConfig: {
        firstInferenceTimeoutMs: 5000,
        steadyInferenceTimeoutMs: 1500
      },
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker1 = createdWorkers[0];
    worker1.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true,
      delegate: 'GPU'
    });
    await initPromise;
    worker1.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 1
    });

    const video = createMockVideo(1.0);
    tracker.processVideoFrame(video, 1000);

    // Verify frame is in-flight
    await Promise.resolve(); // drain microtasks for createImageBitmap
    expect(tracker.isFrameInFlight()).toBe(true);

    // Advance 4,900 ms (under cold-start timeout) -> no timeout yet
    vi.advanceTimersByTime(4900);
    expect(worker1.isTerminated).toBe(false);

    // Advance past 5,000 ms -> cold-start timeout fires
    vi.advanceTimersByTime(200);

    // Worker 1 should be terminated and generation incremented
    expect(worker1.isTerminated).toBe(true);
    expect(tracker.getTelemetry().totalTimeouts).toBe(1);
    expect(tracker.getTelemetry().totalRecoveries).toBe(1);
    expect(tracker.getWorkerGeneration()).toBe(2);
    // New worker should have been instantiated for recovery
    expect(createdWorkers.length).toBe(2);
  });

  it('4. Uses steady-state 1500ms timeout on subsequent inferences after first success', async () => {
    const tracker = new HandTracker({
      watchdogConfig: {
        firstInferenceTimeoutMs: 5000,
        steadyInferenceTimeoutMs: 1500
      },
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true,
      delegate: 'GPU'
    });
    await initPromise;
    worker.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 1
    });

    // Frame 1: complete successfully
    tracker.processVideoFrame(createMockVideo(1.0), 1000);
    await Promise.resolve();
    worker.emitMessage({
      type: 'detection_result',
      workerGeneration: 1,
      sessionId: 1,
      requestId: 1,
      landmarks: [],
      handednesses: [],
      timestamp: 1000,
      transferDuration: 1,
      inferenceDuration: 35
    });

    expect(tracker.isFrameInFlight()).toBe(false);

    // Frame 2: subsequent inference (steady-state)
    tracker.processVideoFrame(createMockVideo(2.0), 1033);
    await Promise.resolve();
    expect(tracker.isFrameInFlight()).toBe(true);

    // Advance 1,400 ms -> should still be alive
    vi.advanceTimersByTime(1400);
    expect(worker.isTerminated).toBe(false);

    // Advance past 1,500 ms -> steady-state timeout fires
    vi.advanceTimersByTime(150);
    expect(worker.isTerminated).toBe(true);
    expect(tracker.getTelemetry().totalTimeouts).toBe(1);
    expect(tracker.getTelemetry().totalRecoveries).toBe(1);
  });

  it('5. Prevents duplicate in-flight requests and enforces backpressure', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;
    worker.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 1
    });

    // Frame 1: Submitted
    tracker.processVideoFrame(createMockVideo(1.0), 1000);
    await Promise.resolve();
    expect(tracker.isFrameInFlight()).toBe(true);

    // Frame 2: While Frame 1 is in-flight, frame 2 must be dropped
    tracker.processVideoFrame(createMockVideo(1.033), 1033);
    expect(tracker.getTelemetry().totalFramesSubmitted).toBe(1);
    expect(tracker.getTelemetry().totalFramesDropped).toBe(1);
  });

  it('6. Recreates worker and resets state when worker encounters unhandled error event', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker1 = createdWorkers[0];
    worker1.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;

    // Trigger unexpected worker error event
    worker1.emitError(new Error('Out of memory in WebAssembly linear memory'));

    expect(worker1.isTerminated).toBe(true);
    expect(tracker.getTelemetry().totalRecoveries).toBe(1);
    expect(tracker.getWorkerGeneration()).toBe(2);
    expect(createdWorkers.length).toBe(2);
  });

  it('7. Discards responses from mismatched or stale sessions', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    let receivedResult = false;
    tracker.setOnResultListener(() => {
      receivedResult = true;
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;
    worker.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 1
    });

    tracker.processVideoFrame(createMockVideo(1.0), 1000);
    await Promise.resolve();

    // Worker emits response with mismatched session ID (e.g. 99)
    worker.emitMessage({
      type: 'detection_result',
      workerGeneration: 1,
      sessionId: 99,
      requestId: 1,
      landmarks: [[{ x: 0, y: 0, z: 0 }]],
      handednesses: [],
      timestamp: 1000,
      transferDuration: 1,
      inferenceDuration: 30
    });

    expect(receivedResult).toBe(false);
    expect(tracker.getTelemetry().totalFramesProcessed).toBe(0);
  });

  it('8. Discards stale responses with outdated request ID or worker generation', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    let resultCount = 0;
    tracker.setOnResultListener(() => {
      resultCount++;
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;
    worker.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 1
    });

    tracker.processVideoFrame(createMockVideo(1.0), 1000);
    await Promise.resolve();

    // Outdated request ID (0 instead of 1)
    worker.emitMessage({
      type: 'detection_result',
      workerGeneration: 1,
      sessionId: 1,
      requestId: 0,
      landmarks: [],
      handednesses: [],
      timestamp: 1000,
      transferDuration: 1,
      inferenceDuration: 30
    });

    // Outdated worker generation (0 instead of 1)
    worker.emitMessage({
      type: 'detection_result',
      workerGeneration: 0,
      sessionId: 1,
      requestId: 1,
      landmarks: [],
      handednesses: [],
      timestamp: 1000,
      transferDuration: 1,
      inferenceDuration: 30
    });

    expect(resultCount).toBe(0);
    expect(tracker.getTelemetry().totalFramesProcessed).toBe(0);
  });

  it('9. Resets in-flight status and increments session when camera stops during inference', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;
    worker.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 1
    });

    tracker.processVideoFrame(createMockVideo(1.0), 1000);
    await Promise.resolve();
    expect(tracker.isFrameInFlight()).toBe(true);

    const sessionBeforeReset = tracker.getCurrentSessionId();

    // Camera stops -> reset() is invoked
    tracker.reset();

    expect(tracker.isFrameInFlight()).toBe(false);
    expect(tracker.getCurrentSessionId()).toBeGreaterThan(sessionBeforeReset);

    // Stale message arriving after camera stopped is rejected
    worker.emitMessage({
      type: 'detection_result',
      workerGeneration: 1,
      sessionId: sessionBeforeReset,
      requestId: 1,
      landmarks: [],
      handednesses: [],
      timestamp: 1000,
      transferDuration: 1,
      inferenceDuration: 30
    });

    expect(tracker.getTelemetry().totalFramesProcessed).toBe(0);
  });

  it('10. Executes complete two-way cleanup handshake upon disposal', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;

    const disposePromise = tracker.dispose();

    // Verify CLEANUP message was dispatched to worker
    const cleanupMsg = worker.messagesReceived.find((m) => m.type === 'cleanup') as any;
    expect(cleanupMsg).toBeDefined();

    // Worker finishes inference, calls task.close(), and responds with cleanup_done
    worker.emitMessage({
      type: 'cleanup_done',
      workerGeneration: cleanupMsg.workerGeneration,
      sessionId: cleanupMsg.sessionId,
      requestId: cleanupMsg.requestId
    });

    const acknowledged = await disposePromise;
    expect(acknowledged).toBe(true);
    expect(worker.isTerminated).toBe(true);
  });

  it('11. Falls back to emergency forced termination if cleanup acknowledgement times out', async () => {
    const tracker = new HandTracker({
      watchdogConfig: { cleanupTimeoutMs: 2000 },
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;

    const disposePromise = tracker.dispose();

    // Worker hangs and does NOT respond with cleanup_done
    vi.advanceTimersByTime(2100);

    const acknowledged = await disposePromise;
    expect(acknowledged).toBe(false);
    expect(worker.isTerminated).toBe(true);
    expect(tracker.getTelemetry().totalTimeouts).toBe(1);
  });

  it('12. Supports repeated initialization and disposal cycles without state leakage', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    for (let cycle = 1; cycle <= 3; cycle++) {
      const initPromise = tracker.initialize();
      const worker = createdWorkers[createdWorkers.length - 1];
      worker.emitMessage({
        type: 'init_done',
        workerGeneration: tracker.getWorkerGeneration(),
        sessionId: tracker.getCurrentSessionId(),
        success: true
      });
      const success = await initPromise;
      expect(success).toBe(true);

      const disposePromise = tracker.dispose();
      const cleanupMsg = worker.messagesReceived.find((m) => m.type === 'cleanup') as any;
      worker.emitMessage({
        type: 'cleanup_done',
        workerGeneration: cleanupMsg.workerGeneration,
        sessionId: cleanupMsg.sessionId,
        requestId: cleanupMsg.requestId
      });
      const ack = await disposePromise;
      expect(ack).toBe(true);
      expect(worker.isTerminated).toBe(true);
      expect(tracker.getReady()).toBe(false);
    }

    expect(createdWorkers.length).toBe(3);
    for (const w of createdWorkers) {
      expect(w.isTerminated).toBe(true);
    }
  });

  it('13. Isolates telemetry samples across reset() and dispose() without cross-session contamination', async () => {
    const tracker = new HandTracker({
      workerFactory: createWorkerFactory()
    });

    const initPromise = tracker.initialize();
    const worker1 = createdWorkers[0];
    worker1.emitMessage({
      type: 'init_done',
      workerGeneration: 1,
      sessionId: 1,
      success: true
    });
    await initPromise;
    worker1.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 1
    });

    // Session 1 records a slow 190ms inference
    tracker.processVideoFrame(createMockVideo(1.0), 1000);
    await Promise.resolve();
    worker1.emitMessage({
      type: 'detection_result',
      workerGeneration: 1,
      sessionId: 1,
      requestId: 1,
      landmarks: [],
      handednesses: [],
      timestamp: 1000,
      transferDuration: 1,
      inferenceDuration: 190
    });

    expect(tracker.getTelemetry().inferenceDurationMs.median).toBe(190);
    expect(tracker.getTelemetry().totalFramesProcessed).toBe(1);

    // Reset for Session 2 -> telemetry samples must be cleared immediately
    tracker.reset();
    expect(tracker.getTelemetry().inferenceDurationMs.median).toBe(0);
    expect(tracker.getTelemetry().totalFramesProcessed).toBe(0);

    // Session 2 acknowledges and records a fast 46ms inference
    worker1.emitMessage({
      type: 'session_ready',
      workerGeneration: 1,
      sessionId: 2
    });
    tracker.processVideoFrame(createMockVideo(2.0), 2000);
    await Promise.resolve();
    worker1.emitMessage({
      type: 'detection_result',
      workerGeneration: 1,
      sessionId: 2,
      requestId: 2,
      landmarks: [],
      handednesses: [],
      timestamp: 2000,
      transferDuration: 1,
      inferenceDuration: 46
    });

    expect(tracker.getTelemetry().inferenceDurationMs.median).toBe(46);
    expect(tracker.getTelemetry().totalFramesProcessed).toBe(1);

    // Dispose clears telemetry cleanly
    const disposePromise = tracker.dispose();
    const cleanupMsg = worker1.messagesReceived.find((m) => m.type === 'cleanup') as any;
    worker1.emitMessage({
      type: 'cleanup_done',
      workerGeneration: cleanupMsg.workerGeneration,
      sessionId: cleanupMsg.sessionId,
      requestId: cleanupMsg.requestId
    });
    await disposePromise;
    expect(tracker.getTelemetry().inferenceDurationMs.median).toBe(0);
    expect(tracker.getTelemetry().totalFramesProcessed).toBe(0);
  });
});
