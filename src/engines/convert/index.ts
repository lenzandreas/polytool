import type { Converter } from '../types';
import { imageConverter } from './image';
import { documentConverter } from './document';
import { dataConverter } from './data';
import { mediaConverter } from './media';

const converters: Converter[] = [imageConverter, documentConverter, dataConverter, mediaConverter];

export function converterFor(from: string, to: string): Converter | undefined {
  return converters.find((c) => c.targets(from).includes(to));
}

/** Targets that are handled by ffmpeg.wasm (needs the large engine download). */
export function usesMediaEngine(from: string, to: string): boolean {
  return converterFor(from, to) === mediaConverter;
}
