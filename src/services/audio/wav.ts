/**
 * WAV (RIFF/WAVE) reading — real parsing, no library.
 *
 * This exists for two reasons:
 *
 *   1. A WAV file carries its own format (sample rate, channels, bit depth) and
 *      its own sample count, so a transcription can be planned from the bytes
 *      alone, without trusting a filename.
 *   2. 16-bit PCM WAV is the one container this app can decode to samples in
 *      JavaScript, which means a genuinely transcribed file is possible on a
 *      machine with no native decoder — and, more importantly, that the pipeline
 *      can be tested with real samples instead of invented text.
 *
 * What it does not do: 8-bit unsigned and 32-bit float are read (they exist in
 * the wild) but converted; compressed WAV variants (`WAVE_FORMAT_EXTENSIBLE`
 * with a compressed subformat, IMA ADPCM, µ-law) are refused with a reason rather
 * than decoded wrongly.
 */

export interface WavInfo {
  ok: boolean;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  /** Total samples per channel. */
  frameCount: number;
  durationSeconds: number;
  format: 'pcm-int16' | 'pcm-int8' | 'pcm-int24' | 'pcm-int32' | 'float32' | 'unknown';
  /** Byte offset of the sample data, and its length. */
  dataOffset: number;
  dataLength: number;
  reason?: string;
}

const RIFF = 0x52494646; // "RIFF"
const WAVE = 0x57415645; // "WAVE"
const FMT = 0x666d7420; // "fmt "
const DATA = 0x64617461; // "data"

function readAscii(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  );
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  );
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

export function readWav(bytes: Uint8Array): WavInfo {
  const empty: WavInfo = {
    ok: false,
    sampleRate: 0,
    channels: 0,
    bitsPerSample: 0,
    frameCount: 0,
    durationSeconds: 0,
    format: 'unknown',
    dataOffset: 0,
    dataLength: 0,
  };
  if (bytes.length < 44) return { ...empty, reason: 'This file is too short to be a WAV file.' };
  if (readAscii(bytes, 0) !== RIFF || readAscii(bytes, 8) !== WAVE) {
    return { ...empty, reason: 'This file does not start with a RIFF/WAVE header.' };
  }

  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let audioFormat = 0;
  let dataOffset = 0;
  let dataLength = 0;

  // Walk the chunk table rather than assuming a 44-byte header: real files carry
  // LIST/INFO, fact and cue chunks before the samples.
  while (offset + 8 <= bytes.length) {
    const id = readAscii(bytes, offset);
    const size = readU32(bytes, offset + 4);
    const body = offset + 8;

    if (id === FMT) {
      audioFormat = readU16(bytes, body);
      channels = readU16(bytes, body + 2);
      sampleRate = readU32(bytes, body + 4);
      bitsPerSample = readU16(bytes, body + 14);
      // WAVE_FORMAT_EXTENSIBLE: the real format lives in the sub-format GUID,
      // whose first two bytes are the classic format tag.
      if (audioFormat === 0xfffe && size >= 40) {
        audioFormat = readU16(bytes, body + 24);
      }
    } else if (id === DATA) {
      dataOffset = body;
      // A streaming writer can leave 0xFFFFFFFF here; clamp to the real length.
      dataLength = Math.min(size, bytes.length - body);
      break;
    }

    // Chunks are word-aligned.
    offset = body + size + (size % 2);
  }

  if (!sampleRate || !channels) {
    return { ...empty, reason: 'This WAV file has no readable format chunk.' };
  }
  if (!dataOffset || dataLength === 0) {
    return { ...empty, reason: 'This WAV file contains no audio samples.' };
  }

  const frameBytes = channels * (bitsPerSample / 8);
  const frameCount = frameBytes > 0 ? Math.floor(dataLength / frameBytes) : 0;
  const durationSeconds = sampleRate > 0 ? frameCount / sampleRate : 0;

  let format: WavInfo['format'] = 'unknown';
  if (audioFormat === 1) {
    format =
      bitsPerSample === 8
        ? 'pcm-int8'
        : bitsPerSample === 16
          ? 'pcm-int16'
          : bitsPerSample === 24
            ? 'pcm-int24'
            : bitsPerSample === 32
              ? 'pcm-int32'
              : 'unknown';
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    format = 'float32';
  }

  if (format === 'unknown') {
    return {
      ...empty,
      sampleRate,
      channels,
      bitsPerSample,
      dataOffset,
      dataLength,
      reason: `This WAV file uses a compressed or exotic sample format (tag ${audioFormat}, ${bitsPerSample}-bit), which is not decoded here.`,
    };
  }

  return {
    ok: true,
    sampleRate,
    channels,
    bitsPerSample,
    frameCount,
    durationSeconds,
    format,
    dataOffset,
    dataLength,
  };
}

/**
 * Convert WAV samples to the single-channel 16-bit 16 kHz stream a speech engine
 * expects. Down-mixing averages the channels; resampling is a simple linear
 * interpolation, which is honest about what it is: good enough for recognition,
 * not a studio resampler.
 */
export function wavToEnginePcm(
  bytes: Uint8Array,
  info: WavInfo,
  targetRate = 16_000,
): Int16Array | null {
  if (!info.ok || info.frameCount === 0) return null;

  const { channels, bitsPerSample, format, dataOffset, frameCount } = info;
  const view = new DataView(bytes.buffer, bytes.byteOffset + dataOffset, info.dataLength);
  const bytesPerSample = bitsPerSample / 8;
  const mono = new Float32Array(frameCount);

  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const at = frame * channels * bytesPerSample + channel * bytesPerSample;
      let value = 0;
      if (format === 'pcm-int16') value = view.getInt16(at, true) / 32768;
      else if (format === 'pcm-int8') value = (view.getUint8(at) - 128) / 128;
      else if (format === 'pcm-int24') {
        const b0 = view.getUint8(at);
        const b1 = view.getUint8(at + 1);
        const b2 = view.getInt8(at + 2);
        value = ((b2 << 16) | (b1 << 8) | b0) / 8_388_608;
      } else if (format === 'pcm-int32') value = view.getInt32(at, true) / 2_147_483_648;
      else if (format === 'float32') value = view.getFloat32(at, true);
      sum += value;
    }
    mono[frame] = Math.max(-1, Math.min(1, sum / channels));
  }

  if (info.sampleRate === targetRate) {
    const out = new Int16Array(mono.length);
    for (let i = 0; i < mono.length; i += 1) out[i] = Math.round(mono[i] * 32767);
    return out;
  }

  const ratio = info.sampleRate / targetRate;
  const length = Math.floor(mono.length / ratio);
  const out = new Int16Array(Math.max(0, length));
  for (let i = 0; i < out.length; i += 1) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(mono.length - 1, left + 1);
    const fraction = position - left;
    const value = mono[left] * (1 - fraction) + mono[right] * fraction;
    out[i] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  }
  return out;
}

/** A short RMS level series (0–1), used for the level meter and silent-region checks. */
export function levelsFromPcm(pcm: Int16Array, buckets = 60): number[] {
  if (pcm.length === 0) return [];
  const size = Math.max(1, Math.floor(pcm.length / buckets));
  const out: number[] = [];
  for (let start = 0; start < pcm.length; start += size) {
    let sum = 0;
    const end = Math.min(pcm.length, start + size);
    for (let i = start; i < end; i += 1) {
      const value = pcm[i] / 32768;
      sum += value * value;
    }
    out.push(Math.sqrt(sum / Math.max(1, end - start)));
  }
  return out;
}
