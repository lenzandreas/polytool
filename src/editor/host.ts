import type { EditRecipe } from './recipe';

/** What an editor needs from the app. */
export interface EditorHost {
  file: File;
  /** Detected format id of the file. */
  from: string;
  edit?: EditRecipe;
  /** Called with the new recipe (undefined = no edits) and, for images, a small preview. */
  apply(edit: EditRecipe | undefined, thumb?: Blob): void;
  /** Add a new file to the list (e.g. a video frame saved as image). */
  addFile(file: File): void;
  toast(msg: string): void;
}
