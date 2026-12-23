export type CameraErrorCode = 'no-camera' | 'denied' | 'busy' | 'unknown';
export class CameraError extends Error {
  constructor(readonly code: CameraErrorCode, message: string) { super(message); }
}

function describe(e: unknown): CameraError {
  const name = (e as DOMException)?.name ?? '';
  switch (name) {
    case 'NotFoundError': case 'DevicesNotFoundError': case 'OverconstrainedError':
      return new CameraError('no-camera', 'No camera found. Plug one in or turn it on, then try again.');
    case 'NotAllowedError': case 'PermissionDeniedError': case 'SecurityError':
      return new CameraError('denied', 'Camera access is blocked. Allow it in Windows Settings > Privacy & security > Camera.');
    case 'NotReadableError': case 'TrackStartError': case 'AbortError':
      return new CameraError('busy', 'The camera could not be started. Another app may be using it.');
    default:
      return new CameraError('unknown', `Camera error: ${(e as Error)?.message || name || 'unknown'}`);
  }
}

export async function openCamera(deviceId?: string): Promise<MediaStream> {
  const media = globalThis.navigator?.mediaDevices;
  if (!media?.getUserMedia) throw new CameraError('no-camera', 'This system offers no camera access.');
  // 720p keeps enough pixels on a hand at arm's length; the browser trades frame rate against size to get close.
  const want = (id?: string): MediaStreamConstraints => ({
    audio: false,
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60, min: 15 }, ...(id ? { deviceId: { exact: id } } : { facingMode: 'user' }) },
  });
  const attempts: MediaStreamConstraints[] = deviceId ? [want(deviceId), want()] : [want()];
  attempts.push({ audio: false, video: deviceId ? { deviceId: { ideal: deviceId } } : true });
  let last: unknown;
  for (const c of attempts) {
    try { return await media.getUserMedia(c); } catch (e) {
      last = e;
      // Only wrong constraints or a vanished device are worth another attempt.
      if (!['OverconstrainedError', 'NotFoundError'].includes((e as DOMException)?.name)) break;
    }
  }
  throw describe(last);
}

export async function listCameras(): Promise<{ id: string; label: string }[]> {
  const all = (await globalThis.navigator?.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? [];
  return all.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

export const stopStream = (s: MediaStream | null) => s?.getTracks().forEach((t) => t.stop());
