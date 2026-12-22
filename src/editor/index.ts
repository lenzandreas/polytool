import type { EditorHost } from './host';
import type { Category } from '../engines/types';

/** Which editor (if any) can open a file of this category. */
export function editorKind(category: Category | undefined): 'image' | 'audio' | 'video' | null {
  return category === 'image' || category === 'audio' || category === 'video' ? category : null;
}

/** Open the editor for a file. Editors are loaded on demand. */
export async function openEditor(kind: 'image' | 'audio' | 'video', host: EditorHost): Promise<void> {
  if (kind === 'image') return (await import('./imageEditor')).openImageEditor(host);
  if (kind === 'audio') return (await import('./audioEditor')).openAudioEditor(host);
  return (await import('./videoEditor')).openVideoEditor(host);
}

export type { EditorHost } from './host';
