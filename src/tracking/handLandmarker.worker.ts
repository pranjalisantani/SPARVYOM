import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import '@mediapipe/tasks-vision/vision_wasm_module_internal.js';

let landmarker: HandLandmarker | null = null;
let lastTimestamp = -1;
let currentWorkerGeneration = 0;
let currentWorkerSessionId = 0;

export interface WorkerInitMessage {
  type: 'init';
  workerGeneration: number;
  sessionId: number;
  wasmPath?: string;
  modelAssetPath?: string;
  delegate?: 'GPU' | 'CPU';
}

export interface WorkerActivateSessionMessage {
  type: 'activate_session';
  workerGeneration: number;
  sessionId: number;
}

export interface WorkerDetectMessage {
  type: 'detect';
  workerGeneration: number;
  sessionId: number;
  requestId: number;
  imageBitmap: ImageBitmap;
  timestamp: number;
  transferStart: number;
}

export interface WorkerCleanupMessage {
  type: 'cleanup';
  workerGeneration: number;
  sessionId: number;
  requestId: number;
}

export type WorkerInMessage =
  | WorkerInitMessage
  | WorkerActivateSessionMessage
  | WorkerDetectMessage
  | WorkerCleanupMessage;

export interface SerializedLandmark {
  x: number;
  y: number;
  z: number;
}

export interface SerializedCategory {
  categoryName: string;
  score: number;
  index: number;
}

export interface WorkerInitDoneResponse {
  type: 'init_done';
  workerGeneration: number;
  sessionId: number;
  success: boolean;
  delegate?: 'GPU' | 'CPU';
  error?: string;
}

export interface WorkerSessionReadyResponse {
  type: 'session_ready';
  workerGeneration: number;
  sessionId: number;
}

export interface WorkerDetectionResponse {
  type: 'detection_result';
  workerGeneration: number;
  sessionId: number;
  requestId: number;
  landmarks: SerializedLandmark[][];
  handednesses: SerializedCategory[][];
  timestamp: number;
  transferDuration: number;
  inferenceDuration: number;
}

export interface WorkerErrorResponse {
  type: 'error';
  workerGeneration?: number;
  sessionId?: number;
  requestId?: number;
  error: string;
  timestamp?: number;
}

export interface WorkerCleanupDoneResponse {
  type: 'cleanup_done';
  workerGeneration: number;
  sessionId: number;
  requestId: number;
}

export type WorkerOutMessage =
  | WorkerInitDoneResponse
  | WorkerSessionReadyResponse
  | WorkerDetectionResponse
  | WorkerErrorResponse
  | WorkerCleanupDoneResponse;

const ctx = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerInMessage>) => void) | null;
  postMessage: (message: WorkerOutMessage) => void;
};

ctx.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'init') {
    currentWorkerGeneration = msg.workerGeneration;
    currentWorkerSessionId = msg.sessionId;
    const wasmPath = msg.wasmPath || '/wasm';
    const modelAssetPath = msg.modelAssetPath || '/models/hand_landmarker.task';

    try {
      // Use locally served WASM assets and module loader
      const rawVision = await FilesetResolver.forVisionTasks(wasmPath, true);

      // In ES module workers, vision_wasm_module_internal.js is statically imported
      // to define self.ModuleFactory natively. Clearing wasmLoaderPath prevents internal
      // MediaPipe code from trying document.createElement in worker scope.
      const vision = {
        ...rawVision,
        wasmLoaderPath: ''
      } as any;

      // 1. Attempt GPU delegate only when explicitly requested
      if (msg.delegate === 'GPU') {
        try {
          landmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath,
              delegate: 'GPU'
            },
            numHands: 2,
            runningMode: 'VIDEO',
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5
          });
          ctx.postMessage({
            type: 'init_done',
            workerGeneration: msg.workerGeneration,
            sessionId: msg.sessionId,
            success: true,
            delegate: 'GPU'
          });
          return;
        } catch (gpuErr) {
          console.warn('Worker: GPU delegate unavailable in worker context, falling back to CPU delegate:', gpuErr);
        }
      }

      // 2. Safe CPU fallback
      landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath,
          delegate: 'CPU'
        },
        numHands: 2,
        runningMode: 'VIDEO',
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
      });
      ctx.postMessage({
        type: 'init_done',
        workerGeneration: msg.workerGeneration,
        sessionId: msg.sessionId,
        success: true,
        delegate: 'CPU'
      });
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error('Worker: Failed to initialize HandLandmarker:', errorMessage);
      ctx.postMessage({
        type: 'init_done',
        workerGeneration: msg.workerGeneration,
        sessionId: msg.sessionId,
        success: false,
        error: errorMessage
      });
    }
  } else if (msg.type === 'activate_session') {
    currentWorkerGeneration = msg.workerGeneration;
    currentWorkerSessionId = msg.sessionId;
    lastTimestamp = -1; // Reset monotonic video timestamp sequence for new stream
    ctx.postMessage({
      type: 'session_ready',
      workerGeneration: msg.workerGeneration,
      sessionId: msg.sessionId
    });
  } else if (msg.type === 'detect') {
    const { workerGeneration, sessionId, requestId, imageBitmap, timestamp, transferStart } = msg;
    const transferDuration = Math.max(0, performance.now() - transferStart);

    // Discard frames from mismatched session or worker generation
    if (workerGeneration !== currentWorkerGeneration || sessionId !== currentWorkerSessionId) {
      if (imageBitmap) {
        try {
          imageBitmap.close();
        } catch {}
      }
      return;
    }

    if (!landmarker) {
      if (imageBitmap) {
        try {
          imageBitmap.close();
        } catch {}
      }
      ctx.postMessage({
        type: 'error',
        workerGeneration,
        sessionId,
        requestId,
        error: 'HandLandmarker is not initialized in worker',
        timestamp
      });
      return;
    }

    const t0 = performance.now();
    try {
      // Enforce strictly monotonic timestamp required by MediaPipe VIDEO mode
      const safeTimestamp = Math.max(Math.round(timestamp), lastTimestamp + 1);
      lastTimestamp = safeTimestamp;

      const results = landmarker.detectForVideo(imageBitmap, safeTimestamp);
      const inferenceDuration = Math.max(0, performance.now() - t0);

      // Serialize lightweight landmark and handedness data
      const serializedLandmarks: SerializedLandmark[][] = results.landmarks
        ? results.landmarks.map((handLms) =>
            handLms.map((lm) => ({ x: lm.x, y: lm.y, z: lm.z }))
          )
        : [];

      const serializedHandedness: SerializedCategory[][] = results.handednesses
        ? results.handednesses.map((catList) =>
            catList.map((cat) => ({
              categoryName: cat.categoryName,
              score: cat.score,
              index: cat.index
            }))
          )
        : [];

      ctx.postMessage({
        type: 'detection_result',
        workerGeneration,
        sessionId,
        requestId,
        landmarks: serializedLandmarks,
        handednesses: serializedHandedness,
        timestamp,
        transferDuration,
        inferenceDuration
      });
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      ctx.postMessage({
        type: 'error',
        workerGeneration,
        sessionId,
        requestId,
        error: errorMessage,
        timestamp
      });
    } finally {
      // Guarantee ImageBitmap disposal on all paths
      if (imageBitmap) {
        try {
          imageBitmap.close();
        } catch {}
      }
    }
  } else if (msg.type === 'cleanup') {
    const { workerGeneration, sessionId, requestId } = msg;
    if (landmarker) {
      try {
        landmarker.close();
      } catch (err) {
        console.warn('Worker: Error during landmarker.close():', err);
      }
      landmarker = null;
    }
    lastTimestamp = -1;
    ctx.postMessage({
      type: 'cleanup_done',
      workerGeneration,
      sessionId,
      requestId
    });
  }
};
