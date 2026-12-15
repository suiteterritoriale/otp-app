// QR code reading and writing with zxing-cpp compiled to WebAssembly.
// The .wasm file is bundled with the app: by default zxing-wasm would fetch it
// from a CDN, which the CSP blocks anyway.

import { prepareZXingModule, readBarcodes, writeBarcode } from "zxing-wasm/full";
import wasmUrl from "zxing-wasm/full/zxing_full.wasm?url";

prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path),
  },
});

/**
 * Returns the text of every QR code found in the image. A file (Blob) is
 * decoded by zxing-cpp inside WebAssembly (PNG, JPEG, GIF, BMP), never by the
 * browser's image decoders: do not draw untrusted files on a canvas first.
 */
export async function readQrCodes(input: Blob | ImageData): Promise<string[]> {
  const results = await readBarcodes(input, {
    formats: ["QRCode"],
    tryHarder: true,
    maxNumberOfSymbols: 4,
  });
  return results.filter((r) => r.isValid).map((r) => r.text);
}

/** Renders `text` as an SVG QR code, ready to be used as an image source. */
export async function qrCodeSvg(text: string): Promise<string> {
  const result = await writeBarcode(text, { format: "QRCode", options: "ecLevel=M", scale: 6 });
  if (result.error) throw new Error(result.error);
  return URL.createObjectURL(new Blob([result.svg], { type: "image/svg+xml" }));
}
