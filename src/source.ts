/**
 * Minimal random-access byte source abstraction.
 *
 * JPEG parsing can read a whole file, but MP4 files are often hundreds of
 * megabytes. The MP4 scanner uses this interface so it can read only box
 * headers and the few boxes that contain C2PA or NonRealTimeMeta data.
 */

export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** In-memory source used by tests and by callers that already have bytes. */
export class Uint8ArraySource implements ByteSource {
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get size(): number {
    return this.bytes.length;
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    const start = Math.max(0, Math.min(offset, this.bytes.length));
    const end = Math.max(start, Math.min(offset + length, this.bytes.length));
    return this.bytes.subarray(start, end);
  }
}
