import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CameraManager } from './CameraManager';

describe('CameraManager Error Handling & Lifecycle', () => {
  const originalNavigator = globalThis.navigator;

  const mockMediaDevices = (getUserMediaMock: any) => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        mediaDevices: {
          getUserMedia: getUserMediaMock,
          enumerateDevices: vi.fn().mockResolvedValue([
            { kind: 'videoinput', deviceId: 'cam-1', label: 'Integrated Webcam' }
          ])
        }
      },
      configurable: true
    });
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true
    });
  });

  it('handles NotAllowedError with actionable permission-denied message', async () => {
    const err = new Error('Permission denied');
    err.name = 'NotAllowedError';
    mockMediaDevices(vi.fn().mockRejectedValue(err));

    const cm = new CameraManager();
    const ok = await cm.startStream();
    const state = cm.getState();

    expect(ok).toBe(false);
    expect(state.isStreaming).toBe(false);
    expect(state.permission).toBe('denied');
    expect(state.error).toContain('Camera permission was denied');
  });

  it('handles NotFoundError when no camera hardware is available', async () => {
    const err = new Error('Requested device not found');
    err.name = 'NotFoundError';
    mockMediaDevices(vi.fn().mockRejectedValue(err));

    const cm = new CameraManager();
    const ok = await cm.startStream();
    const state = cm.getState();

    expect(ok).toBe(false);
    expect(state.isStreaming).toBe(false);
    expect(state.error).toContain('No camera device was detected');
  });

  it('handles NotReadableError when camera is in use by another app', async () => {
    const err = new Error('Could not start video source');
    err.name = 'NotReadableError';
    mockMediaDevices(vi.fn().mockRejectedValue(err));

    const cm = new CameraManager();
    const ok = await cm.startStream();

    expect(ok).toBe(false);
    expect(cm.getState().error).toContain('currently in use');
  });

  it('handles mid-stream disconnection via track.onended and supports clean restart', async () => {
    const fakeTrack: any = {
      stop: vi.fn(),
      onended: null
    };
    const fakeStream: any = {
      getTracks: () => [fakeTrack],
      getVideoTracks: () => [fakeTrack]
    };

    mockMediaDevices(vi.fn().mockResolvedValue(fakeStream));

    const cm = new CameraManager();
    const ok = await cm.startStream();
    expect(ok).toBe(true);
    expect(cm.getState().isStreaming).toBe(true);
    expect(typeof fakeTrack.onended).toBe('function');

    // Simulate physical webcam unplug
    fakeTrack.onended();
    expect(cm.getState().isStreaming).toBe(false);
    expect(cm.getState().error).toContain('Camera disconnected');

    // Restart stream cleanly
    const restarted = await cm.startStream();
    expect(restarted).toBe(true);
    expect(cm.getState().isStreaming).toBe(true);
    expect(cm.getState().error).toBeNull();

    cm.stopStream();
    expect(fakeTrack.stop).toHaveBeenCalled();
    expect(cm.getState().isStreaming).toBe(false);
  });

  it('cleans up acquired media stream tracks if video.play() fails', async () => {
    const fakeVideo: any = { play: vi.fn().mockRejectedValue(new Error('Autoplay blocked')), srcObject: null };
    Object.defineProperty(globalThis, 'document', {
      value: { createElement: () => fakeVideo },
      configurable: true
    });

    const fakeTrack: any = {
      stop: vi.fn(),
      onended: null
    };
    const fakeStream: any = {
      getTracks: () => [fakeTrack],
      getVideoTracks: () => [fakeTrack]
    };
    mockMediaDevices(vi.fn().mockResolvedValue(fakeStream));

    const cm = new CameraManager();
    const ok = await cm.startStream();
    expect(ok).toBe(false);
    expect(fakeTrack.stop).toHaveBeenCalledTimes(1);
    expect(cm.getState().isStreaming).toBe(false);
    expect(fakeVideo.srcObject).toBeNull();
    delete (globalThis as any).document;
  });

  it('discards late getUserMedia() response if stopStream() cancelled initialization', async () => {
    let resolveMedia!: (stream: any) => void;
    const pendingPromise = new Promise((resolve) => {
      resolveMedia = resolve;
    });
    mockMediaDevices(vi.fn().mockReturnValue(pendingPromise));

    const cm = new CameraManager();
    const startPromise = cm.startStream();

    // Cancel while getUserMedia() is still pending
    cm.stopStream();

    const lateTrack: any = { stop: vi.fn(), onended: null };
    const lateStream: any = {
      getTracks: () => [lateTrack],
      getVideoTracks: () => [lateTrack]
    };
    resolveMedia(lateStream);

    const ok = await startPromise;
    expect(ok).toBe(false);
    expect(lateTrack.stop).toHaveBeenCalledTimes(1);
    expect(cm.getState().isStreaming).toBe(false);
  });

  it('supersedes earlier startStream() when switching cameras during initialization', async () => {
    const fakeVideo: any = { play: vi.fn().mockResolvedValue(undefined), srcObject: null };
    Object.defineProperty(globalThis, 'document', {
      value: { createElement: () => fakeVideo },
      configurable: true
    });

    let resolveCamA!: (stream: any) => void;
    let resolveCamB!: (stream: any) => void;
    const getUserMediaMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => { resolveCamA = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveCamB = r; }));

    mockMediaDevices(getUserMediaMock);

    const cm = new CameraManager();

    const pA = cm.startStream('cam-a');
    const pB = cm.startStream('cam-b');

    const trackA: any = { stop: vi.fn(), onended: null };
    const streamA: any = { getTracks: () => [trackA], getVideoTracks: () => [trackA] };
    const trackB: any = { stop: vi.fn(), onended: null };
    const streamB: any = { getTracks: () => [trackB], getVideoTracks: () => [trackB] };

    resolveCamB(streamB);
    expect(await pB).toBe(true);

    // Cam A resolves late -> must be stopped and ignored
    resolveCamA(streamA);
    expect(await pA).toBe(false);

    expect(trackA.stop).toHaveBeenCalledTimes(1);
    expect(trackB.stop).not.toHaveBeenCalled();
    expect(cm.getState().isStreaming).toBe(true);
    expect(cm.getState().selectedDeviceId).toBe('cam-b');
    delete (globalThis as any).document;
  });

  it('cleans up permission listener and active stream on dispose()', async () => {
    const fakeVideo: any = { play: vi.fn().mockResolvedValue(undefined), srcObject: null };
    Object.defineProperty(globalThis, 'document', {
      value: { createElement: () => fakeVideo },
      configurable: true
    });

    const fakePermissionStatus: any = { state: 'granted', onchange: null };
    const fakeTrack: any = { stop: vi.fn(), onended: null };
    const fakeStream: any = { getTracks: () => [fakeTrack], getVideoTracks: () => [fakeTrack] };

    Object.defineProperty(globalThis, 'navigator', {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(fakeStream),
          enumerateDevices: vi.fn().mockResolvedValue([])
        },
        permissions: {
          query: vi.fn().mockResolvedValue(fakePermissionStatus)
        }
      },
      configurable: true
    });

    const cm = new CameraManager();
    await cm.checkPermissions();
    expect(typeof fakePermissionStatus.onchange).toBe('function');

    await cm.startStream();

    cm.dispose();
    expect(fakeTrack.stop).toHaveBeenCalledTimes(1);
    expect(fakePermissionStatus.onchange).toBeNull();
    expect(cm.getState().isStreaming).toBe(false);
    delete (globalThis as any).document;
  });
});
