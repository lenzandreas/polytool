import type { ImageInput } from './ops.ts';

/** Reads the EXIF orientation of a JPEG (1 = upright), or 1 if absent. */
export function jpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 1;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset);
    const size = view.getUint16(offset + 2);
    if (marker === 0xffe1 && offset + 10 <= view.byteLength && view.getUint32(offset + 4) === 0x45786966) {
      const tiff = offset + 10;
      if (tiff + 8 > view.byteLength) return 1;
      const little = view.getUint16(tiff) === 0x4949;
      const ifd = tiff + view.getUint32(tiff + 4, little);
      if (ifd + 2 > view.byteLength) return 1;
      const entries = view.getUint16(ifd, little);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > view.byteLength) return 1;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
    offset += 2 + size;
  }
  return 1;
}

/**
 * Prepares an image file for embedding, without location, camera data and so
 * on. The pictures in JPEG and PNG files are used as they are
 * (no quality loss); other formats, and photos that are only rotated via
 * EXIF, are redrawn by the browser first.
 */
export async function prepareImage(file: File, format?: string): Promise<ImageInput> {
  // HEIC, TIFF and SVG need their own decoders.
  if (format === 'heic' || format === 'tiff' || format === 'svg') {
    const { decodeImage } = await import('../convert/image.ts');
    const src = await decodeImage(file, format);
    const canvas = document.createElement('canvas');
    canvas.width = src.width;
    canvas.height = src.height;
    canvas.getContext('2d')!.drawImage(src, 0, 0);
    const kind = format === 'heic' ? 'jpg' : 'png';
    return { bytes: await canvasBytes(canvas, kind), kind };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (isJpeg && jpegOrientation(bytes) === 1) {
    // Nobody expects a PDF to tell where a photo was taken.
    const { cleanPhoto } = await import('../photo-meta.ts');
    try {
      return { bytes: cleanPhoto(bytes, 'jpg', 'all'), kind: 'jpg' };
    } catch (err) {
      console.warn(err); // drawn again below, which loses the hidden data as well
    }
  }
  if (isPng) return { bytes, kind: 'png' };
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  const kind = isJpeg ? 'jpg' : 'png';
  return { bytes: await canvasBytes(canvas, kind), kind };
}

async function canvasBytes(canvas: HTMLCanvasElement, kind: 'jpg' | 'png'): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), kind === 'jpg' ? 'image/jpeg' : 'image/png', 0.92),
  );
  return new Uint8Array(await blob.arrayBuffer());
}
