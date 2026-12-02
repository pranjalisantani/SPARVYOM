import * as THREE from 'three';
import { HandData, HandLandmark, BimanualMetrics, Handedness, GestureType } from '../types/gestures';
import { OneEuroFilter3D } from '../math/oneEuroFilter';
import { INTERACTION_PARAMS } from '../config/constants';
import {
  SerializedLandmark,
  SerializedCategory,
  WorkerOutMessage
} from './handLandmarker.worker';

export interface WatchdogConfig {
  /** Worker and model initialization timeout in ms (default: 15,000 ms) */
  initTimeoutMs: number;
  /** Provisional cold-start timeout for the first GPU inference (default: 5,000 ms) */
  firstInferenceTimeoutMs: number;
  /** Provisional steady-state timeout for subsequent inferences (default: 1,500 ms) */
  steadyInferenceTimeoutMs: number;
  /** Provisional timeout for worker cleanup acknowledgement (default: 2,000 ms) */
  cleanupTimeoutMs: number;
}

export const DEFAULT_WATCHDOG_CONFIG: WatchdogConfig = {
  initTimeoutMs: 15000,
  firstInferenceTimeoutMs: 5000,
  steadyInferenceTimeoutMs: 1500,
  cleanupTimeoutMs: 2000
};

export interface TrackingTelemetry {
  inferenceDurationMs: { avg: number; median: number; p95: number };
  transferDurationMs: { avg: number; median: number; p95: number };
  roundTripLatencyMs: { avg: number; median: number; p95: number };
  trackingUpdateHz: number;
  totalFramesSubmitted: number;
  totalFramesProcessed: number;
  totalFramesDropped: number;
  totalTimeouts: number;
  totalRecoveries: number;
  activeDelegate: 'GPU' | 'CPU' | 'NONE';
}

export interface HandTrackerOptions {
  watchdogConfig?: Partial<WatchdogConfig>;
  workerFactory?: () => Worker;
  wasmPath?: string;
  modelAssetPath?: string;
  delegate?: 'GPU' | 'CPU';
  onProgress?: (status: string) => void;
}

export class HandTracker {
  private worker: Worker | null = null;
  private workerFactory: () => Worker;
  private isInitializing = false;
  private isReady = false;
  private isSessionActive = false;
  private isRecovering = false;
  private isDisposing = false;
  private activeDelegate: 'GPU' | 'CPU' | 'NONE' = 'NONE';

  // Session & Lifecycle Synchronization
  private workerGeneration = 0;
  private currentSessionId = 0;
  private currentRequestId = 0;
  private completedInferences = 0;
  private isInFlight = false;
  private lastVideoTime = -1;

  // Watchdog Timers & Settings
  public readonly watchdogConfig: WatchdogConfig;
  private wasmPath: string;
  private modelAssetPath: string;
  private preferredDelegate: 'GPU' | 'CPU';
  private onProgress?: (status: string) => void;

  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private initTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private initResolver: ((success: boolean) => void) | null = null;

  private lastResult: { hands: HandData[]; bimanual: BimanualMetrics } = {
    hands: [],
    bimanual: {
      handCount: 0,
      hands: [],
      centerPoint: new THREE.Vector3(),
      spanDistance: 0,
      spanDelta: 0,
      isFraming: false
    }
  };

  // Smoothing filters: 2 hands x 21 landmarks
  private filters: OneEuroFilter3D[][] = [];
  private lastPalmCenters: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3()];
  private lastTimestamps: number[] = [0, 0];

  // Telemetry buffers (rolling window of last 120 samples)
  private readonly maxSamples = 120;
  private inferenceSamples: number[] = [];
  private transferSamples: number[] = [];
  private latencySamples: number[] = [];
  private resultTimestamps: number[] = [];
  private totalSubmitted = 0;
  private totalProcessed = 0;
  private totalDropped = 0;
  private totalTimeouts = 0;
  private totalRecoveries = 0;

  private onResultListener?: (data: { hands: HandData[]; bimanual: BimanualMetrics }) => void;

  constructor(options?: HandTrackerOptions) {
    this.watchdogConfig = {
      ...DEFAULT_WATCHDOG_CONFIG,
      ...(options?.watchdogConfig || {})
    };
    this.workerFactory =
      options?.workerFactory ||
      (() =>
        new Worker(
          new URL('./handLandmarker.worker.ts', import.meta.url),
          { type: 'module' }
        ));
    this.wasmPath = options?.wasmPath || '/wasm';
    this.modelAssetPath = options?.modelAssetPath || '/models/hand_landmarker.task';
    this.preferredDelegate = options?.delegate || 'CPU';
    this.onProgress = options?.onProgress;

    this.initFilters();
  }

  private initFilters(): void {
    this.filters = [];
    for (let h = 0; h < 2; h++) {
      const handFilters: OneEuroFilter3D[] = [];
      for (let l = 0; l < 21; l++) {
        handFilters.push(
          new OneEuroFilter3D(
            INTERACTION_PARAMS.oneEuroMinCutoff,
            INTERACTION_PARAMS.oneEuroBeta,
            INTERACTION_PARAMS.oneEuroDcutoff
          )
        );
      }
      this.filters.push(handFilters);
    }
  }

  public async initialize(): Promise<boolean> {
    if (this.isReady && this.worker) return true;
    if (this.isInitializing) return false;

    this.isInitializing = true;
    this.workerGeneration++;
    this.currentSessionId++;
    this.completedInferences = 0;
    this.isInFlight = false;
    this.isSessionActive = false;

    if (!this.isRecovering) {
      this.resetTelemetrySamples();
    }

    const activeGen = this.workerGeneration;
    const activeSession = this.currentSessionId;

    this.onProgress?.('Spawning tracking worker...');

    return new Promise<boolean>((resolve) => {
      this.initResolver = resolve;

      try {
        this.worker = this.workerFactory();

        this.worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
          this.handleWorkerMessage(event.data);
        };

        this.worker.onerror = (err) => {
          console.error('[HandTracker] Worker error event:', err);
          this.handleWorkerFailure('Worker encountered unhandled error event');
        };

        // Initialization Watchdog Timer
        this.initTimeoutTimer = setTimeout(() => {
          if (this.isInitializing && this.workerGeneration === activeGen) {
            console.error(
              `[HandTracker] Worker initialization timed out after ${this.watchdogConfig.initTimeoutMs}ms`
            );
            this.clearInitTimer();
            this.isInitializing = false;
            this.isReady = false;
            this.activeDelegate = 'NONE';
            this.totalTimeouts++;
            resolve(false);
          }
        }, this.watchdogConfig.initTimeoutMs);

        this.onProgress?.('Loading WebAssembly and hand landmark model...');

        // Send initialization message to worker
        this.worker.postMessage({
          type: 'init',
          workerGeneration: activeGen,
          sessionId: activeSession,
          wasmPath: this.wasmPath,
          modelAssetPath: this.modelAssetPath,
          delegate: this.preferredDelegate
        });
      } catch (err) {
        console.error('[HandTracker] Failed to create Worker:', err);
        this.clearInitTimer();
        this.isInitializing = false;
        this.isReady = false;
        resolve(false);
      }
    });
  }

  private clearInitTimer(): void {
    if (this.initTimeoutTimer) {
      clearTimeout(this.initTimeoutTimer);
      this.initTimeoutTimer = null;
    }
  }

  private clearWatchdogTimer(): void {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private handleWorkerMessage(msg: WorkerOutMessage): void {
    if (!msg) return;

    // Reject messages from outdated worker generations
    if ('workerGeneration' in msg && msg.workerGeneration !== undefined && msg.workerGeneration !== this.workerGeneration) {
      return;
    }

    if (msg.type === 'init_done') {
      if (msg.sessionId !== this.currentSessionId || msg.workerGeneration !== this.workerGeneration) {
        return;
      }
      this.clearInitTimer();
      this.isInitializing = false;

      if (msg.success) {
        this.isReady = true;
        this.activeDelegate = msg.delegate || 'CPU';
        this.onProgress?.(`Worker initialized successfully (${this.activeDelegate} delegate)`);

        // Send session activation to worker and pause frame submission until acknowledged
        this.worker?.postMessage({
          type: 'activate_session',
          workerGeneration: this.workerGeneration,
          sessionId: this.currentSessionId
        });

        if (this.initResolver) {
          this.initResolver(true);
          this.initResolver = null;
        }
      } else {
        console.error('[HandTracker] Worker initialization failed:', msg.error);
        this.isReady = false;
        this.activeDelegate = 'NONE';
        if (this.initResolver) {
          this.initResolver(false);
          this.initResolver = null;
        }
      }
    } else if (msg.type === 'session_ready') {
      if (msg.sessionId === this.currentSessionId && msg.workerGeneration === this.workerGeneration) {
        this.isSessionActive = true;
      }
    } else if (msg.type === 'detection_result') {
      // Discard stale responses from previous sessions or requests
      if (
        msg.workerGeneration !== this.workerGeneration ||
        msg.sessionId !== this.currentSessionId ||
        msg.requestId !== this.currentRequestId
      ) {
        return;
      }

      this.clearWatchdogTimer();
      this.isInFlight = false;
      this.completedInferences++;

      const now = performance.now();
      const roundTrip = Math.max(0, now - msg.timestamp);

      // Record telemetry
      this.totalProcessed++;
      this.pushSample(this.inferenceSamples, msg.inferenceDuration);
      this.pushSample(this.transferSamples, msg.transferDuration);
      this.pushSample(this.latencySamples, roundTrip);
      this.pushSample(this.resultTimestamps, now);

      // Process landmarks and notify listener
      this.lastResult = this.processLandmarks(msg.landmarks, msg.handednesses, msg.timestamp);
      this.onResultListener?.(this.lastResult);
    } else if (msg.type === 'error') {
      if (msg.workerGeneration !== this.workerGeneration || msg.sessionId !== this.currentSessionId) {
        return;
      }
      this.clearWatchdogTimer();
      this.isInFlight = false;
      console.warn('[HandTracker] Worker inference warning:', msg.error);
    }
  }

  private handleWatchdogTimeout(): void {
    this.clearWatchdogTimer();
    this.totalTimeouts++;
    this.handleWorkerFailure('Inference watchdog timeout');
  }

  /**
   * Safe Worker Recovery Protocol:
   * Invalidates current worker generation, terminates the stalled worker,
   * resets backpressure and frame submission, and recreates the worker.
   */
  private async handleWorkerFailure(reason: string): Promise<void> {
    if (this.isDisposing) return;

    console.warn(`[HandTracker] Entering worker recovery: ${reason}`);
    this.totalRecoveries++;
    this.clearWatchdogTimer();
    this.clearInitTimer();

    // 1. Invalidate current state immediately
    this.isReady = false;
    this.isSessionActive = false;
    this.isInFlight = false;
    this.resetTelemetrySamples();
    this.isInitializing = false;
    this.isRecovering = true;

    // 2. Terminate the unresponsive or failed worker thread
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch (err) {
        console.warn('[HandTracker] Error terminating failed worker:', err);
      }
      this.worker = null;
    }

    // 3. Recreate and reinitialize safely (initialize() increments workerGeneration & sessionId)
    try {
      this.onProgress?.('Recovering tracking worker...');
      await this.initialize();
    } catch (err) {
      console.error('[HandTracker] Worker recovery failed:', err);
    } finally {
      this.isRecovering = false;
    }
  }

  private pushSample(arr: number[], val: number): void {
    arr.push(val);
    if (arr.length > this.maxSamples) {
      arr.shift();
    }
  }

  /**
   * Non-blocking frame dispatch.
   * Drops frames if a prior frame is in-flight (backpressure) or if session is unacknowledged.
   */
  public processVideoFrame(
    video: HTMLVideoElement,
    timestamp: number
  ): { hands: HandData[]; bimanual: BimanualMetrics } {
    if (
      !this.isReady ||
      !this.worker ||
      !this.isSessionActive ||
      this.isRecovering ||
      this.isDisposing ||
      video.readyState < 2 ||
      video.videoWidth === 0
    ) {
      return this.lastResult;
    }

    // Skip redundant dispatch if video frame has not advanced
    if (video.currentTime === this.lastVideoTime) {
      return this.lastResult;
    }

    // Backpressure check: exactly one frame in flight
    if (this.isInFlight) {
      this.totalDropped++;
      return this.lastResult;
    }

    const currentGen = this.workerGeneration;
    const currentSession = this.currentSessionId;
    const currentReq = ++this.currentRequestId;

    this.lastVideoTime = video.currentTime;
    this.isInFlight = true;
    this.totalSubmitted++;

    // Select timeout based on inference phase (Cold-Start vs Steady-State)
    const timeoutDuration =
      this.completedInferences === 0
        ? this.watchdogConfig.firstInferenceTimeoutMs
        : this.watchdogConfig.steadyInferenceTimeoutMs;

    this.watchdogTimer = setTimeout(() => {
      if (
        this.isInFlight &&
        this.workerGeneration === currentGen &&
        this.currentSessionId === currentSession &&
        this.currentRequestId === currentReq
      ) {
        console.warn(
          `[HandTracker] Watchdog timeout (${timeoutDuration}ms) on inference req #${currentReq}. Entering recovery...`
        );
        this.handleWatchdogTimeout();
      }
    }, timeoutDuration);

    const transferStart = performance.now();

    // Create transferable ImageBitmap off the video element
    createImageBitmap(video)
      .then((imageBitmap) => {
        // If session or worker changed during async bitmap creation, drop and clean up
        if (
          !this.isReady ||
          !this.worker ||
          !this.isSessionActive ||
          this.workerGeneration !== currentGen ||
          this.currentSessionId !== currentSession
        ) {
          try {
            imageBitmap.close();
          } catch {}
          this.clearWatchdogTimer();
          this.isInFlight = false;
          return;
        }

        // Transfer ImageBitmap ownership to worker
        this.worker.postMessage(
          {
            type: 'detect',
            workerGeneration: currentGen,
            sessionId: currentSession,
            requestId: currentReq,
            imageBitmap,
            timestamp,
            transferStart
          },
          [imageBitmap]
        );
      })
      .catch((err) => {
        console.warn('[HandTracker] createImageBitmap failed:', err);
        this.clearWatchdogTimer();
        this.isInFlight = false;
      });

    return this.lastResult;
  }

  /**
   * Processes raw landmark coordinates into smoothed 3D world vectors,
   * finger extensions, gesture classifiers, and bimanual metrics.
   */
  private processLandmarks(
    rawLandmarksList: SerializedLandmark[][],
    rawHandednessList: SerializedCategory[][],
    timestamp: number
  ): { hands: HandData[]; bimanual: BimanualMetrics } {
    const hands: HandData[] = [];

    if (rawLandmarksList && rawLandmarksList.length > 0) {
      for (let h = 0; h < rawLandmarksList.length; h++) {
        const rawLandmarks = rawLandmarksList[h];
        const handedness: Handedness =
          rawHandednessList[h] && rawHandednessList[h][0]?.categoryName === 'Left'
            ? 'Left'
            : 'Right';

        // 1. Apply One-Euro filter across all 21 keypoints
        const smoothedLandmarks: HandLandmark[] = [];
        for (let l = 0; l < 21; l++) {
          const raw = rawLandmarks[l];
          const rawVec = new THREE.Vector3(raw.x, raw.y, raw.z);
          const smoothedVec = this.filters[h][l].filter(rawVec, timestamp);
          smoothedLandmarks.push({
            x: smoothedVec.x,
            y: smoothedVec.y,
            z: smoothedVec.z
          });
        }

        // 2. Map landmarks to 3D world space (Mirrored camera view)
        const wrist = smoothedLandmarks[0];
        const middleMcp = smoothedLandmarks[9];
        const indexTip = smoothedLandmarks[8];
        const thumbTip = smoothedLandmarks[4];
        const pinkyMcp = smoothedLandmarks[17];

        const palmX = -((middleMcp.x + wrist.x) * 0.5 - 0.5) * 16.0;
        const palmY = -((middleMcp.y + wrist.y) * 0.5 - 0.5) * 12.0;
        const palmZ = -((middleMcp.z + wrist.z) * 0.5) * 15.0;
        const palmCenter = new THREE.Vector3(palmX, palmY, palmZ);

        // 3. Compute velocity vector
        const dt = Math.max((timestamp - this.lastTimestamps[h]) / 1000.0, 1e-4);
        const velocity = palmCenter.clone().sub(this.lastPalmCenters[h]).divideScalar(dt);
        this.lastPalmCenters[h].copy(palmCenter);
        this.lastTimestamps[h] = timestamp;

        // 4. Compute palm normal vector
        const vWristToMiddle = new THREE.Vector3(
          middleMcp.x - wrist.x,
          middleMcp.y - wrist.y,
          middleMcp.z - wrist.z
        );
        const vWristToPinky = new THREE.Vector3(
          pinkyMcp.x - wrist.x,
          pinkyMcp.y - wrist.y,
          pinkyMcp.z - wrist.z
        );
        const palmNormal = new THREE.Vector3().crossVectors(vWristToMiddle, vWristToPinky).normalize();

        // 5. Compute pinch metric & midpoint
        const dx = thumbTip.x - indexTip.x;
        const dy = thumbTip.y - indexTip.y;
        const dz = thumbTip.z - indexTip.z;
        const pinchDistance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const isPinching = pinchDistance < INTERACTION_PARAMS.pinchThreshold;

        const pinchMidpoint = new THREE.Vector3(
          -((thumbTip.x + indexTip.x) * 0.5 - 0.5) * 16.0,
          -((thumbTip.y + indexTip.y) * 0.5 - 0.5) * 12.0,
          -((thumbTip.z + indexTip.z) * 0.5) * 15.0
        );

        // 6. Finger extension tests
        const isFingerExtended = (tipIdx: number, pipIdx: number) => {
          const tip = smoothedLandmarks[tipIdx];
          const pip = smoothedLandmarks[pipIdx];
          const dTipWrist = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
          const dPipWrist = Math.hypot(pip.x - wrist.x, pip.y - wrist.y);
          return dTipWrist > dPipWrist * 1.15;
        };

        const indexExtended = isFingerExtended(8, 6);
        const middleExtended = isFingerExtended(12, 10);
        const ringExtended = isFingerExtended(16, 14);
        const pinkyExtended = isFingerExtended(20, 18);

        const extendedCount =
          (indexExtended ? 1 : 0) +
          (middleExtended ? 1 : 0) +
          (ringExtended ? 1 : 0) +
          (pinkyExtended ? 1 : 0);

        const isOpenPalm = extendedCount >= 3;
        const isFist = extendedCount === 0;

        // 7. Thumbs up heuristic
        const isThumbUp =
          thumbTip.y < smoothedLandmarks[2].y - 0.08 &&
          thumbTip.y < indexTip.y - 0.05 &&
          extendedCount <= 1;

        // 8. Classify gesture
        let gesture: GestureType = 'none';
        if (isThumbUp) gesture = 'thumbs_up';
        else if (isPinching) gesture = 'pinch';
        else if (isFist) gesture = 'fist';
        else if (isOpenPalm) gesture = 'open_palm';
        else if (indexExtended && extendedCount === 1) gesture = 'point';

        hands.push({
          handedness,
          landmarks: smoothedLandmarks,
          palmCenter,
          palmNormal,
          velocity,
          pinchDistance,
          pinchMidpoint,
          isPinching,
          isOpenPalm,
          isFist,
          isThumbsUp: isThumbUp,
          confidence: rawHandednessList[h][0]?.score || 0.9,
          gesture
        });
      }
    }

    // 9. Compute Bimanual (Two-Hand) Metrics
    const bimanual: BimanualMetrics = {
      handCount: hands.length,
      hands,
      centerPoint: new THREE.Vector3(),
      spanDistance: 0,
      spanDelta: 0,
      isFraming: false
    };

    if (hands.length === 2) {
      const h1 = hands[0].palmCenter;
      const h2 = hands[1].palmCenter;
      bimanual.centerPoint.copy(h1).add(h2).multiplyScalar(0.5);
      bimanual.spanDistance = h1.distanceTo(h2);

      const isBothPinchingOrFraming =
        (hands[0].isPinching || hands[0].gesture === 'point') &&
        (hands[1].isPinching || hands[1].gesture === 'point');
      bimanual.isFraming = isBothPinchingOrFraming;
    }

    return { hands, bimanual };
  }

  public getLatestResult(): { hands: HandData[]; bimanual: BimanualMetrics } {
    return this.lastResult;
  }

  public setOnResultListener(
    listener: (data: { hands: HandData[]; bimanual: BimanualMetrics }) => void
  ): void {
    this.onResultListener = listener;
  }

  public getReady(): boolean {
    return this.isReady && this.isSessionActive;
  }

  public getDelegate(): 'GPU' | 'CPU' | 'NONE' {
    return this.activeDelegate;
  }

  public getCurrentSessionId(): number {
    return this.currentSessionId;
  }

  public getWorkerGeneration(): number {
    return this.workerGeneration;
  }

  public isFrameInFlight(): boolean {
    return this.isInFlight;
  }

  /**
   * Clears per-session latency and frequency sample buffers so diagnostics
   * never bleed across independent tracking sessions.
   */
  public resetTelemetrySamples(): void {
    this.inferenceSamples = [];
    this.transferSamples = [];
    this.latencySamples = [];
    this.resultTimestamps = [];
    this.totalSubmitted = 0;
    this.totalProcessed = 0;
    this.totalDropped = 0;
  }

  /**
   * Resets session tracking state when camera stops or restarts.
   * Increments session ID, clears session telemetry samples, unblocks in-flight gates,
   * and requests session activation.
   */
  public reset(): void {
    this.clearWatchdogTimer();
    this.currentSessionId++;
    this.isInFlight = false;
    this.isSessionActive = false;
    this.lastVideoTime = -1;
    this.resetTelemetrySamples();
    this.lastResult = {
      hands: [],
      bimanual: {
        handCount: 0,
        hands: [],
        centerPoint: new THREE.Vector3(),
        spanDistance: 0,
        spanDelta: 0,
        isFraming: false
      }
    };
    this.initFilters();

    // Notify worker to reset video monotonic timestamp and acknowledge new session
    if (this.worker && this.isReady) {
      this.worker.postMessage({
        type: 'activate_session',
        workerGeneration: this.workerGeneration,
        sessionId: this.currentSessionId
      });
    }
  }

  public getTelemetry(): TrackingTelemetry {
    const calcStats = (data: number[]) => {
      if (data.length === 0) return { avg: 0, median: 0, p95: 0 };
      const sorted = [...data].sort((a, b) => a - b);
      const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
      const median = sorted[Math.floor(sorted.length * 0.5)];
      const p95 = sorted[Math.floor(sorted.length * 0.95)] || sorted[sorted.length - 1];
      return { avg, median, p95 };
    };

    let updateHz = 0;
    if (this.resultTimestamps.length > 1) {
      const deltas: number[] = [];
      for (let i = 1; i < this.resultTimestamps.length; i++) {
        deltas.push(this.resultTimestamps[i] - this.resultTimestamps[i - 1]);
      }
      const avgDelta = deltas.reduce((a, b) => a + b, 0) / deltas.length;
      updateHz = avgDelta > 0 ? 1000.0 / avgDelta : 0;
    }

    return {
      inferenceDurationMs: calcStats(this.inferenceSamples),
      transferDurationMs: calcStats(this.transferSamples),
      roundTripLatencyMs: calcStats(this.latencySamples),
      trackingUpdateHz: updateHz,
      totalFramesSubmitted: this.totalSubmitted,
      totalFramesProcessed: this.totalProcessed,
      totalFramesDropped: this.totalDropped,
      totalTimeouts: this.totalTimeouts,
      totalRecoveries: this.totalRecoveries,
      activeDelegate: this.activeDelegate
    };
  }

  /**
   * Idempotent two-way graceful disposal protocol:
   * 1. Pauses frame submission
   * 2. Invalidates current session and worker generation
   * 3. Dispatches CLEANUP request to worker
   * 4. Awaits CLEANUP_DONE acknowledgment with provisional 2,000ms timeout
   * 5. Falls back to immediate termination if acknowledgement times out
   */
  public async dispose(): Promise<boolean> {
    if (this.isDisposing) return true;
    this.isDisposing = true;

    this.clearWatchdogTimer();
    this.clearInitTimer();

    const activeGen = ++this.workerGeneration;
    const activeSession = ++this.currentSessionId;
    const cleanupReq = ++this.currentRequestId;

    this.isReady = false;
    this.isSessionActive = false;
    this.isInFlight = false;
    this.resetTelemetrySamples();

    if (!this.worker) {
      this.isDisposing = false;
      return true;
    }

    const workerToClean = this.worker;
    this.worker = null;

    return new Promise<boolean>((resolve) => {
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const finishDisposal = (acknowledged: boolean) => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        try {
          if (typeof workerToClean.removeEventListener === 'function') {
            workerToClean.removeEventListener('message', cleanupListener as EventListener);
          }
        } catch {}
        try {
          workerToClean.terminate();
        } catch (err) {
          console.warn('[HandTracker] Worker terminate warning during cleanup:', err);
        }
        this.isDisposing = false;
        resolve(acknowledged);
      };

      const cleanupListener = (event: MessageEvent<WorkerOutMessage>) => {
        const msg = event.data;
        if (
          msg &&
          msg.type === 'cleanup_done' &&
          msg.requestId === cleanupReq
        ) {
          finishDisposal(true);
        }
      };

      try {
        if (typeof workerToClean.addEventListener === 'function') {
          workerToClean.addEventListener('message', cleanupListener as EventListener);
        } else {
          const prevOnMessage = workerToClean.onmessage;
          workerToClean.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
            if (prevOnMessage) {
              prevOnMessage.call(workerToClean, event);
            }
            cleanupListener(event);
          };
        }
      } catch {
        const prevOnMessage = workerToClean.onmessage;
        workerToClean.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
          if (prevOnMessage) {
            prevOnMessage.call(workerToClean, event);
          }
          cleanupListener(event);
        };
      }

      // Cleanup acknowledgement timeout fallback
      timeoutTimer = setTimeout(() => {
        console.warn(
          `[HandTracker] Cleanup acknowledgement timed out after ${this.watchdogConfig.cleanupTimeoutMs}ms; executing forced termination.`
        );
        this.totalTimeouts++;
        finishDisposal(false);
      }, this.watchdogConfig.cleanupTimeoutMs);

      try {
        workerToClean.postMessage({
          type: 'cleanup',
          workerGeneration: activeGen,
          sessionId: activeSession,
          requestId: cleanupReq
        });
      } catch (err) {
        console.warn('[HandTracker] Failed to post cleanup message:', err);
        finishDisposal(false);
      }
    });
  }
}
