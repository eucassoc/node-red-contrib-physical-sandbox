/**
 * A camera connected to the computer the pane runs on, as the background (2026-12-12). After PS.com
 * app/src/video-source.js (openCamera, listCameras) and video-rules.js (cameraChoices), commit 533b010.
 *
 * **Nothing here is sent anywhere**: the camera's stream goes to the element and no further. Node-RED
 * only hears that the background is "this computer's camera" (`{kind: 'camera'}`).
 *
 * Reasons thrown are CameraError, with the key of the words to show.
 */

/** How long a camera may take to say what size it is before it is given up on [ms]. */
const METADATA_TIMEOUT_MS = 8000;

export class CameraError extends Error {
  constructor(readonly key: 'cameraMissing' | 'cameraDenied') { super(key); }
}

export interface CameraChoice { deviceId: string; label: string | null; n: number }

/**
 * The cameras to choose between, from what the browser lists (enumerateDevices). A browser gives a
 * camera's name only once the page has been allowed to use one; before that it is told by its number.
 */
export function cameraChoices(devices: readonly { kind: string; deviceId: string; label?: string }[] | null | undefined): CameraChoice[] {
  return (devices ?? [])
    .filter((device) => device?.kind === 'videoinput' && device.deviceId)
    .map((device, index) => ({ deviceId: device.deviceId, label: device.label?.trim() || null, n: index + 1 }));
}

/** The cameras of this computer; none from a browser that will not list them. */
export async function listCameras(): Promise<CameraChoice[]> {
  try {
    return cameraChoices(await navigator.mediaDevices.enumerateDevices());
  } catch {
    return [];
  }
}

export interface OpenCamera {
  element: HTMLVideoElement;
  width: number;
  height: number;
  /** Which camera the browser actually gave: the one to mark in the list. */
  deviceId: string | null;
  dispose(): void;
}

function whenSized(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(false), METADATA_TIMEOUT_MS);
    function done(ok: boolean): void {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('error', onError);
      if (ok && video.videoWidth > 0 && video.videoHeight > 0) resolve();
      else reject(new CameraError('cameraDenied'));
    }
    function onMeta(): void { done(true); }
    function onError(): void { done(false); }
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('error', onError);
  });
}

/**
 * Open a camera of this computer: the one asked for by id, or else the one facing away where there
 * is a choice. Needs a secure page (localhost, or Node-RED over https) and, in the editor's sidebar,
 * an iframe allowed the camera (editor.html).
 */
export async function openCamera(deviceId: string | null = null): Promise<OpenCamera> {
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraError('cameraMissing');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
      },
      audio: false,
    });
  } catch {
    throw new CameraError('cameraDenied');
  }
  const stop = () => { for (const track of stream.getTracks()) track.stop(); };
  const video = document.createElement('video');
  // Muted and inline, or a browser will not start it without a press
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await whenSized(video);
    await video.play();
  } catch (error) {
    stop();
    throw error instanceof CameraError ? error : new CameraError('cameraDenied');
  }
  return {
    element: video,
    width: video.videoWidth,
    height: video.videoHeight,
    deviceId: stream.getVideoTracks()[0]?.getSettings?.().deviceId ?? deviceId,
    dispose() { video.pause(); video.srcObject = null; video.remove(); stop(); },
  };
}
