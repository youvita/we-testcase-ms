import { prepareZXingModule } from "zxing-wasm/reader";

import { findQr, type DecodeOutcome } from "@/utils/qr-decode";

/**
 * A picture file read in the browser. Loaded on first use, as it brings the
 * decoder with it.
 */

// Served by this app: by default zxing-wasm fetches it from a CDN.
prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) =>
      path.endsWith(".wasm")
        ? new URL("zxing-wasm/reader/zxing_reader.wasm", import.meta.url).href
        : prefix + path,
  },
});

/** Throws with a message to show when the file is not a readable picture. */
export async function decodeImage(file: File): Promise<DecodeOutcome> {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error("This image cannot be opened. It may be damaged.");
  }
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser cannot read images.");
  try {
    return await findQr({
      width: image.width,
      height: image.height,
      region(x, y, width, height, scale) {
        canvas.width = width * scale;
        canvas.height = height * scale;
        // A transparent background is white, as it shows on a page.
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.imageSmoothingQuality = "high";
        context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
        return context.getImageData(0, 0, canvas.width, canvas.height);
      },
    });
  } finally {
    image.close();
    canvas.width = 0;
  }
}
