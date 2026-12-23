/** Line icons (24 × 24), drawn with the current text colour. */
const PATHS = {
  merge: 'M8 3H5v6M16 3h3v6M5 9c0 5 7 4 7 9M19 9c0 5-7 4-7 9M12 18v3',
  split: 'M12 3v5M12 8c0 5-7 4-7 9v4M12 8c0 5 7 4 7 9v4M3 19l2 2 2-2M17 19l2 2 2-2',
  shrink: 'M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6',
  redact: 'M4 6h16M4 18h9M4 10h16v4H4z',
  pages: 'M4 4h7v9H4zM13 11h7v9h-7zM15 4h5v4M4 16v4h5',
  convert: 'M4 9h14l-4-4M20 15H6l4 4',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01',
  toImages: 'M7 3h13v13H7zM7 13l4-4 4 4 2-2 3 3M4 8v13h13',
  numbers: 'M5 3h14v18H5zM10 17l2-1v4M9 7h6M9 11h6',
  ocr: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 9h8M12 9v7',
  scan: 'M7 4h10v16H7zM10 8h4M10 11h4M2 14.5h20',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM12 9.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2',
  sign: 'M3 17c3 0 4-11 7-11 2.5 0-2 11 1 11 2 0 2-5 4-5s0 4 2 4 2-1 4-1M3 21h18',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  check: 'M4 13l5 5L20 6',
  date: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5M12 8h.01',
  toPdf: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h4',
  edit: 'M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3',
  audio: 'M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  back: 'M19 12H5M11 6l-6 6 6 6',
  save: 'M12 4v12M8 12l4 4 4-4M5 20h14',
  folder: 'M3 6h6l2 2h10v11H3z',
  next: 'M5 12h14M13 6l6 6-6 6',
  close: 'M6 6l12 12M18 6L6 18',
  upload: 'M12 16V4M8 8l4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  shield: 'M12 2L4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5zM9 12l2 2 4-4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16 16l5 5',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
} as const;

export type IconName = keyof typeof PATHS;

const NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName, cls = ''): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon ${cls}`.trim());
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
