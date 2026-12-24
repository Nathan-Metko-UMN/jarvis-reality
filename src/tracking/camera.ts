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

/** What Windows may do to the picture of a newer laptop's camera before any app gets it. Framing crops the picture around the
 *  face, so a head that moves seems to stand still; the other one draws new eyes. */
const EFFECTS = { faceFraming: 'Automatic framing', eyeGazeCorrection: 'Eye contact' } as const;
type Effect = keyof typeof EFFECTS;
type State = Partial<Record<Effect, boolean | string>>;
const isOn = (v: unknown) => v === true || (typeof v === 'string' && v !== 'off' && v !== 'none');
/** Names of the effects that are still on. */
export function cameraEffects(s: MediaStream | null): string[] {
  const now = (s?.getVideoTracks()[0]?.getSettings?.() ?? {}) as State;
  return (Object.keys(EFFECTS) as Effect[]).filter((k) => isOn(now[k])).map((k) => EFFECTS[k]);
}
const OWN_BOX = /\blogi|brio|streamcam|lifecam|c9\d\d|razer|kiyo|elgato|facecam|insta360|obsbot|anker|droidcam|virtual|\bobs\b|iphone|android|phone/i;
const facesUser = (c: { facingMode?: string | string[] } | undefined) => !!c?.facingMode?.includes('user');
/** The camera says that it is the one in the frame of a laptop. */
export const surelyInLid = (s: MediaStream | null): boolean => { const t = s?.getVideoTracks()[0]; return !!t && facesUser(t.getCapabilities?.()) && !OWN_BOX.test(t.label); };
/** Whether this may be the camera in the frame of a laptop. It is one unless something speaks against it: few drivers tell. */
export async function maybeInLid(s: MediaStream | null): Promise<boolean> {
  const track = s?.getVideoTracks()[0];
  if (!track || facesUser(track.getCapabilities?.())) return true;
  if (OWN_BOX.test(track.label)) return false;
  const own = track.getSettings?.().deviceId, all = (await globalThis.navigator?.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? [];
  return !all.some((d) => d.kind === 'videoinput' && d.deviceId !== own && facesUser((d as InputDeviceInfo).getCapabilities?.()));
}
/** Asks for the picture as it is. A camera that knows nothing of this, or refuses, is used all the same. */
async function honest(s: MediaStream): Promise<MediaStream> {
  const track = s.getVideoTracks()[0], can = (track?.getCapabilities?.() ?? {}) as Partial<Record<Effect, unknown[]>>, now = (track?.getSettings?.() ?? {}) as State;
  for (const k of Object.keys(EFFECTS) as Effect[]) {
    const off = can[k]?.find((v) => !isOn(v));
    // Together with others, one refusal would undo all.
    if (isOn(now[k]) && off !== undefined) await track.applyConstraints({ advanced: [{ [k]: off } as MediaTrackConstraintSet] }).catch(() => {});
  }
  return s;
}

/** Fewer pictures per second than this and fast hands get lost between two of them. */
const ENOUGH_FPS = 24;
/** Some cameras give 720p only at 10 or 15 pictures a second and 640 x 480 at 30: hands need the pictures more than the
 *  pixels. Asked of the open camera, so that it stays the same one; whatever refuses is used as it is. */
async function brisk(s: MediaStream): Promise<MediaStream> {
  const track = s.getVideoTracks()[0], rate = track?.getSettings?.().frameRate, most = track?.getCapabilities?.().frameRate?.max;
  if (rate && rate < ENOUGH_FPS && most && most >= ENOUGH_FPS)
    await track.applyConstraints({ width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, min: ENOUGH_FPS } }).catch(() => {});
  return s;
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
    try { return await honest(await brisk(await media.getUserMedia(c))); } catch (e) {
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
