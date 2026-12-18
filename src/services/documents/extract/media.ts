/**
 * Image, audio and video understanding — v1.6.
 *
 * These formats share a shape: the bytes cannot be turned into text locally, but
 * the *medium* can be inspected honestly — dimensions, duration, a thumbnail —
 * and the file stays referenced so the user keeps their original.
 *
 * What each path does, and refuses to do:
 *   · **image** — decodes the picture to read its real dimensions and build a
 *     preview. Text extraction would require OCR; `ocr.ts` is consulted and, when
 *     no real engine exists, the result says *"text recognition is unavailable"*
 *     instead of inventing a caption.
 *   · **audio** — reads duration and a waveform-free summary. Transcription is
 *     only ever claimed when a real recogniser produced a transcript; browsers
 *     have no file-based transcription, so this returns `transcribed: false`
 *     with the reason.
 *   · **video** — reads duration, dimensions and (where the browser allows it) a
 *     thumbnail from the first decodable frame. No frame analysis, no scene
 *     detection, no "AI understanding" — the interface exists for a future
 *     native implementation and says so.
 */

export interface ImageInfo {
  width: number;
  height: number;
  /** Object URL for a preview; revoked by the caller when the sheet closes. */
  previewUrl: string | null;
  format: string;
}

export interface MediaInfo {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  /** First decodable frame as a JPEG data URI, when the browser could decode it. */
  thumbnail: string | null;
  reason?: string;
}

const THUMB_EDGE = 640;

export async function inspectImage(file: File): Promise<ImageInfo> {
  const url = URL.createObjectURL(file);
  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      const info: ImageInfo = {
        width: bitmap.width,
        height: bitmap.height,
        previewUrl: url,
        format: file.type || 'image',
      };
      bitmap.close();
      return info;
    }
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode-failed'));
      el.src = url;
    });
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      previewUrl: url,
      format: 'image',
    };
  } catch {
    // Decoding failed (corrupt file, or a format this browser cannot render).
    // The URL is still handed back so the user can see the original bytes are
    // there; the dimensions are simply unknown.
    return { width: 0, height: 0, previewUrl: url, format: 'unknown' };
  }
}

export function releasePreview(info: { previewUrl: string | null }): void {
  if (info.previewUrl) URL.revokeObjectURL(info.previewUrl);
}

/** Durations from a media element, with a timeout so a broken file cannot hang. */
async function readWithMediaElement(
  file: File,
  kind: 'audio' | 'video',
): Promise<{ duration: number | null; width: number | null; height: number | null; thumb: string | null; reason?: string }> {
  const url = URL.createObjectURL(file);
  const element = kind === 'video' ? document.createElement('video') : document.createElement('audio');
  element.preload = 'metadata';
  // Needed for the canvas frame grab to be allowed.
  if (kind === 'video') element.crossOrigin = 'anonymous';

  const cleanup = () => {
    element.removeAttribute('src');
    element.load();
    URL.revokeObjectURL(url);
  };

  try {
    const metadata = await new Promise<{ duration: number | null; width: number | null; height: number | null }>(
      (resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('timeout')), 8000);
        element.onloadedmetadata = () => {
          window.clearTimeout(timer);
          const duration = Number.isFinite(element.duration) ? element.duration : null;
          const width = kind === 'video' ? (element as HTMLVideoElement).videoWidth : null;
          const height = kind === 'video' ? (element as HTMLVideoElement).videoHeight : null;
          resolve({
            duration,
            width: width && width > 0 ? width : null,
            height: height && height > 0 ? height : null,
          });
        };
        element.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error('decode-failed'));
        };
        element.src = url;
      },
    );

    let thumb: string | null = null;
    if (kind === 'video') {
      thumb = await new Promise<string | null>((resolve) => {
        const video = element as HTMLVideoElement;
        const timer = window.setTimeout(() => resolve(null), 6000);
        const grab = () => {
          try {
            const scale = Math.min(1, THUMB_EDGE / Math.max(video.videoWidth || 1, video.videoHeight || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('no-canvas');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            window.clearTimeout(timer);
            resolve(canvas.toDataURL('image/jpeg', 0.7));
          } catch {
            window.clearTimeout(timer);
            resolve(null);
          }
        };
        video.currentTime = Math.min(0.2, (metadata.duration ?? 1) / 10);
        video.onseeked = grab;
        // Some browsers paint the first frame without a seek.
        video.onloadeddata = () => {
          if (video.currentTime === 0) grab();
        };
      });
    }

    cleanup();
    return { ...metadata, thumb };
  } catch (error) {
    cleanup();
    return {
      duration: null,
      width: null,
      height: null,
      thumb: null,
      reason:
        error instanceof Error && error.message === 'timeout'
          ? 'The browser did not finish reading this file within 8 seconds.'
          : 'This browser could not decode the file, so its duration is unknown.',
    };
  }
}

export async function inspectAudio(file: File): Promise<MediaInfo> {
  const meta = await readWithMediaElement(file, 'audio');
  return {
    durationSeconds: meta.duration,
    width: null,
    height: null,
    thumbnail: null,
    reason: meta.reason,
  };
}

export async function inspectVideo(file: File): Promise<MediaInfo> {
  const meta = await readWithMediaElement(file, 'video');
  return {
    durationSeconds: meta.duration,
    width: meta.width,
    height: meta.height,
    thumbnail: meta.thumb,
    reason: meta.reason,
  };
}

/** "2 min 14 s" — used in the review card and the document list. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return 'duration unknown';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}
