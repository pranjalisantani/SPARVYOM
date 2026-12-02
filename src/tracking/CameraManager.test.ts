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
});
