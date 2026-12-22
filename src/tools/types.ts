import type { OutFile } from '../engines/types';
import type { WorkFile } from '../shell/store';

/** What the app offers a tool while it is open. */
export interface ToolContext {
  /** Files from the shared list that this tool can use. */
  initial: WorkFile[];
  /** Called with usable files that arrive later (picked, dropped or pasted). */
  onFiles(fn: (files: WorkFile[]) => void): void;
  /** Hands picked files to the app, which detects them, keeps them in the list and calls `onFiles`. */
  receive(files: File[]): Promise<void>;
  /** Shows finished files with save buttons. `note` is an optional message about them. */
  deliver(files: OutFile[], opts?: { note?: string; zipName?: string }): void;
  /** Hides an earlier result, e.g. before a new run. */
  clearResult(): void;
  /** Makes the given files the new working files and returns to the start page. */
  continueWith(files: OutFile[]): Promise<void>;
  toast(msg: string, error?: boolean): void;
}

/** Builds a tool's interface into `root`. May return a cleanup function. */
export type Mount = (root: HTMLElement, ctx: ToolContext) => void | (() => void);
