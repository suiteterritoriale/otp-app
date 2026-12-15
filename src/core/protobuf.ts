// Minimal protobuf wire-format reader/writer: only what the Google
// Authenticator migration payload needs (varint and length-delimited fields).

export class ProtobufError extends Error {}

export const WIRE_VARINT = 0;
export const WIRE_FIXED64 = 1;
export const WIRE_LENGTH_DELIMITED = 2;
export const WIRE_FIXED32 = 5;

export interface ProtobufField {
  number: number;
  wireType: number;
  /** Set for varint fields. Values above 2^53 - 1 are rejected. */
  varint?: number;
  /** Set for length-delimited fields. */
  bytes?: Uint8Array;
}

export class ProtobufReader {
  private offset = 0;

  constructor(private readonly buffer: Uint8Array) {}

  get done(): boolean {
    return this.offset >= this.buffer.length;
  }

  readVarint(): number {
    let result = 0;
    let multiplier = 1;
    for (let i = 0; i < 10; i++) {
      if (this.offset >= this.buffer.length) {
        throw new ProtobufError("Truncated varint");
      }
      const byte = this.buffer[this.offset++];
      result += (byte & 0x7f) * multiplier;
      if ((byte & 0x80) === 0) {
        if (!Number.isSafeInteger(result)) {
          throw new ProtobufError("Varint too large");
        }
        return result;
      }
      multiplier *= 128;
    }
    throw new ProtobufError("Varint too long");
  }

  private take(length: number): Uint8Array {
    if (length > this.buffer.length - this.offset) {
      throw new ProtobufError("Truncated field");
    }
    const out = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }

  readField(): ProtobufField {
    const key = this.readVarint();
    const number = Math.floor(key / 8);
    const wireType = key % 8;
    if (number === 0) throw new ProtobufError("Invalid field number");
    switch (wireType) {
      case WIRE_VARINT:
        return { number, wireType, varint: this.readVarint() };
      case WIRE_LENGTH_DELIMITED:
        return { number, wireType, bytes: this.take(this.readVarint()) };
      case WIRE_FIXED64:
        this.take(8);
        return { number, wireType };
      case WIRE_FIXED32:
        this.take(4);
        return { number, wireType };
      default:
        throw new ProtobufError("Unsupported wire type");
    }
  }
}

export class ProtobufWriter {
  private readonly chunks: number[] = [];

  private varint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ProtobufError("Invalid varint value");
    }
    while (value >= 0x80) {
      this.chunks.push((value % 128) | 0x80);
      value = Math.floor(value / 128);
    }
    this.chunks.push(value);
  }

  writeVarint(number: number, value: number): this {
    this.varint(number * 8 + WIRE_VARINT);
    this.varint(value);
    return this;
  }

  writeBytes(number: number, bytes: Uint8Array): this {
    this.varint(number * 8 + WIRE_LENGTH_DELIMITED);
    this.varint(bytes.length);
    for (const byte of bytes) this.chunks.push(byte);
    return this;
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}
