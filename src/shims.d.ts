declare module 'utif' {
  const UTIF: {
    decode(buf: ArrayBuffer): any[];
    decodeImage(buf: ArrayBuffer, ifd: any): void;
    toRGBA8(ifd: any): Uint8Array;
    encodeImage(rgba: ArrayBuffer, w: number, h: number, metadata?: any): ArrayBuffer;
  };
  export default UTIF;
}
declare module 'gifenc' {
  export function GIFEncoder(): {
    writeFrame(index: Uint8Array, w: number, h: number, opts?: { palette?: number[][]; transparent?: boolean; transparentIndex?: number; delay?: number }): void;
    finish(): void;
    bytes(): Uint8Array;
  };
  export function quantize(rgba: Uint8ClampedArray | Uint8Array, maxColors: number, opts?: { format?: string; oneBitAlpha?: boolean | number }): number[][];
  export function applyPalette(rgba: Uint8ClampedArray | Uint8Array, palette: number[][], format?: string): Uint8Array;
}
declare module 'turndown-plugin-gfm' {
  import type TurndownService from 'turndown';
  export const gfm: TurndownService.Plugin;
}
declare module 'html-to-pdfmake' {
  const htmlToPdfmake: (html: string, opts?: Record<string, unknown>) => any;
  export default htmlToPdfmake;
}
declare module 'pdfmake/build/pdfmake';
declare module 'pdfmake/build/vfs_fonts';
