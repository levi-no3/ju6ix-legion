export type TextEncoding = "utf8" | "utf16le" | "utf16be";

export interface DecodedText {
  text: string;
  encoding: TextEncoding;
}

function decodeUtf16Le(buffer: Buffer): string {
  const usable = buffer.length % 2 === 0 ? buffer : buffer.subarray(0, buffer.length - 1);
  return usable.toString("utf16le").replace(/^\uFEFF/, "");
}

function decodeUtf16Be(buffer: Buffer): string {
  const usable = Buffer.from(buffer.length % 2 === 0 ? buffer : buffer.subarray(0, buffer.length - 1));
  usable.swap16();
  return usable.toString("utf16le").replace(/^\uFEFF/, "");
}

export function decodeTextBuffer(buffer: Buffer): DecodedText | null {
  if (buffer.length === 0) return { text: "", encoding: "utf8" };
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { text: decodeUtf16Le(buffer.subarray(2)), encoding: "utf16le" };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return { text: decodeUtf16Be(buffer.subarray(2)), encoding: "utf16be" };
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { text: buffer.subarray(3).toString("utf8"), encoding: "utf8" };
  }

  const sampleLength = Math.min(buffer.length, 8000);
  const sample = buffer.subarray(0, sampleLength);
  let evenZeros = 0;
  let oddZeros = 0;
  for (let index = 0; index < sampleLength; index++) {
    if (sample[index] !== 0) continue;
    if (index % 2 === 0) evenZeros++;
    else oddZeros++;
  }
  const pairs = Math.floor(sampleLength / 2);
  if (pairs >= 4) {
    if (oddZeros >= pairs * 0.3 && oddZeros >= evenZeros * 3) {
      return { text: decodeUtf16Le(buffer), encoding: "utf16le" };
    }
    if (evenZeros >= pairs * 0.3 && evenZeros >= oddZeros * 3) {
      return { text: decodeUtf16Be(buffer), encoding: "utf16be" };
    }
  }
  if (sample.includes(0)) return null;
  return { text: buffer.toString("utf8"), encoding: "utf8" };
}
