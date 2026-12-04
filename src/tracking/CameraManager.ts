import { CameraDeviceInfo, CameraPermissionState, CameraState } from '../types/camera';

export class CameraManager {
  private videoElement: HTMLVideoElement | null = null;
  private currentStream: MediaStream | null = null;
  private permissionStatus: PermissionStatus | null = null;
  private streamRequestId = 0;
  private isDisposed = false;

  private state: CameraState = {
    permission: 'prompt',
    selectedDeviceId: null,
    availableDevices: [],
    isStreaming: false,
    error: null,
    videoWidth: 640,
    videoHeight: 480
  };

  private listeners: Set<(state: CameraState) => void> = new Set();

  constructor() {
    this.createVideoElement();
  }

  private createVideoElement(): void {
    if (typeof document === 'undefined') return;
    this.videoElement = document.createElement('video');
    this.videoElement.autoplay = true;
    this.videoElement.playsInline = true;
    this.videoElement.muted = true;
    this.videoElement.width = 640;
    this.videoElement.height = 480;
  }

  public subscribe(callback: (state: CameraState) => void): () => void {
    this.listeners.add(callback);
    callback(this.state);
    return () => this.listeners.delete(callback);
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener({ ...this.state }));
  }

  private stopMediaStream(stream: MediaStream | null): void {
    if (!stream) return;
    stream.getTracks().forEach((track) => {
      track.onended = null;
      try {
        track.stop();
      } catch {}
    });
  }

  public async checkPermissions(): Promise<CameraPermissionState> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.state.permission = 'unsupported';
      this.notify();
      return 'unsupported';
    }

    try {
      if (navigator.permissions && navigator.permissions.query) {
        const query = await navigator.permissions.query({ name: 'camera' as PermissionName });
        if (this.isDisposed) return query.state as CameraPermissionState;

        if (this.permissionStatus && this.permissionStatus !== query) {
          this.permissionStatus.onchange = null;
        }
        this.permissionStatus = query;
        this.state.permission = query.state as CameraPermissionState;
        query.onchange = () => {
          if (this.isDisposed) return;
          this.state.permission = query.state as CameraPermissionState;
          this.notify();
        };
      }
    } catch {
      // Browser doesn't support permissions.query for camera
    }

    this.notify();
    return this.state.permission;
  }

  public async enumerateDevices(): Promise<CameraDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = devices
        .filter((d) => d.kind === 'videoinput')
        .map((d, index) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${index + 1}`
        }));
      this.state.availableDevices = videoDevices;
      this.notify();
      return videoDevices;
    } catch {
      return [];
    }
  }

  private mapCameraError(err: unknown): { permission: CameraPermissionState; message: string } {
    const errorObj = err as { name?: string; message?: string } | undefined;
    const name = errorObj?.name || '';

    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return {
        permission: 'denied',
        message: 'Camera permission was denied. Allow camera access in your browser address bar to enable hand tracking.'
      };
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return {
        permission: 'prompt',
        message: 'No camera device was detected. Connect a webcam or continue with mouse and keyboard controls.'
      };
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return {
        permission: 'prompt',
        message: 'Camera is currently in use by another application. Close other video apps and try again.'
      };
    }
    if (name === 'OverconstrainedError') {
      return {
        permission: 'prompt',
        message: 'Selected camera could not start at 640x480. Try switching to the default camera.'
      };
    }
    if (name === 'SecurityError') {
      return {
        permission: 'denied',
        message: 'Camera access requires a secure HTTPS or localhost connection.'
      };
    }

    return {
      permission: this.state.permission === 'denied' ? 'denied' : 'prompt',
      message: errorObj?.message || 'Unable to start camera stream. You can continue with mouse and keyboard.'
    };
  }

  public async startStream(preferredDeviceId?: string): Promise<boolean> {
    if (this.isDisposed) return false;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.state.isStreaming = false;
      this.state.permission = 'unsupported';
      this.state.error = 'Camera API is unavailable in this browser context.';
      this.notify();
      return false;
    }

    if (!this.videoElement) this.createVideoElement();

    // Advance request generation to supersede any in-flight startStream() call
    const requestId = ++this.streamRequestId;

    // Cleanly stop any existing stream without clobbering the new requestId
    this.stopMediaStream(this.currentStream);
    this.currentStream = null;
    if (this.videoElement) {
      this.videoElement.srcObject = null;
    }
    this.state.isStreaming = false;

    const constraints: MediaStreamConstraints = {
      audio: false,
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: 'user',
        deviceId: preferredDeviceId ? { exact: preferredDeviceId } : undefined
      }
    };

    let acquiredStream: MediaStream | null = null;

    try {
      acquiredStream = await navigator.mediaDevices.getUserMedia(constraints);

      // Abort if stopStream(), dispose(), or a newer startStream() superseded this request
      if (this.isDisposed || requestId !== this.streamRequestId) {
        this.stopMediaStream(acquiredStream);
        return false;
      }

      this.currentStream = acquiredStream;

      // Handle unexpected mid-stream camera disconnection (unplugged or OS revoked)
      acquiredStream.getVideoTracks().forEach((track) => {
        track.onended = () => {
          if (this.currentStream === acquiredStream && !this.isDisposed) {
            this.stopMediaStream(acquiredStream);
            this.currentStream = null;
            if (this.videoElement) {
              this.videoElement.srcObject = null;
            }
            this.state.isStreaming = false;
            this.state.error = 'Camera disconnected. Reconnect your webcam or continue with mouse and keyboard.';
            this.notify();
          }
        };
      });

      if (this.videoElement) {
        this.videoElement.srcObject = acquiredStream;
        await this.videoElement.play();

        // Re-check cancellation after async play()
        if (this.isDisposed || requestId !== this.streamRequestId) {
          this.stopMediaStream(acquiredStream);
          if (this.currentStream === acquiredStream) {
            this.currentStream = null;
            this.videoElement.srcObject = null;
          }
          return false;
        }

        this.state.videoWidth = this.videoElement.videoWidth || 640;
        this.state.videoHeight = this.videoElement.videoHeight || 480;
      }

      this.state.isStreaming = true;
      this.state.permission = 'granted';
      this.state.error = null;
      this.state.selectedDeviceId = preferredDeviceId || null;

      await this.enumerateDevices();
      if (this.isDisposed || requestId !== this.streamRequestId) {
        return false;
      }

      this.notify();
      return true;
    } catch (err: unknown) {
      // Ensure acquired stream tracks are always released if play() or setup fails
      if (acquiredStream) {
        this.stopMediaStream(acquiredStream);
        if (this.currentStream === acquiredStream) {
          this.currentStream = null;
        }
      }
      if (this.videoElement) {
        this.videoElement.srcObject = null;
      }

      if (this.isDisposed || requestId !== this.streamRequestId) {
        return false;
      }

      console.error('Camera stream access failed:', err);
      const mapped = this.mapCameraError(err);
      this.state.isStreaming = false;
      this.state.permission = mapped.permission;
      this.state.error = mapped.message;
      this.notify();
      return false;
    }
  }

  public stopStream(): void {
    // Invalidate any pending getUserMedia() / play() calls
    this.streamRequestId++;
    this.stopMediaStream(this.currentStream);
    this.currentStream = null;
    if (this.videoElement) {
      this.videoElement.srcObject = null;
    }
    this.state.isStreaming = false;
    this.notify();
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.videoElement;
  }

  public getState(): CameraState {
    return this.state;
  }

  public dispose(): void {
    this.isDisposed = true;
    this.stopStream();
    if (this.permissionStatus) {
      this.permissionStatus.onchange = null;
      this.permissionStatus = null;
    }
    this.listeners.clear();
  }
}
