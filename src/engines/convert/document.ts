import type { Converter, Options, OutFile, Progress } from '../types';
import { ConvertError } from '../types';
import { baseName } from '../formats';
import { encodeCanvas } from './image';

const TEXT_INPUTS = ['docx', 'html', 'md', 'txt'];
const TEXT_OUTPUTS = ['pdf', 'docx', 'html', 'md', 'txt'];
const PDF_OUTPUTS = ['png', 'jpg', 'webp', 'txt'];

/* ------------------------------------------------------------ helpers */

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Parse HTML inertly and strip anything active (scripts, handlers, frames). */
function sanitize(html: string): Document {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,iframe,object,embed,frame,frameset,link,meta,base,noscript,template').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of Array.from(el.attributes)) {
      if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
  });
  return doc;
}

function titleFrom(doc: Document, fallback: string) {
  return doc.querySelector('title')?.textContent?.trim() || doc.querySelector('h1')?.textContent?.trim() || fallback;
}

const BLOCK = new Set(
  'address article aside blockquote dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tbody thead tfoot tr ul'.split(' '),
);

export function htmlToText(root: Node): string {
  let out = '';
  const nl = () => {
    if (out && !out.endsWith('\n')) out += '\n';
  };
  const walk = (n: Node, pre: boolean, listIdx?: { n: number; ordered: boolean }) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = n.textContent ?? '';
      out += pre ? t : t.replace(/\s+/g, ' ');
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'style' || tag === 'head') return;
    if (tag === 'br') return void (out += '\n');
    if (tag === 'hr') return void (nl(), (out += '----------\n'));
    const block = BLOCK.has(tag);
    if (block) nl();
    if (tag === 'li' && listIdx) out += listIdx.ordered ? `${++listIdx.n}. ` : '• ';
    const childList = tag === 'ul' || tag === 'ol' ? { n: 0, ordered: tag === 'ol' } : listIdx;
    el.childNodes.forEach((c, i) => {
      walk(c, pre || tag === 'pre', childList);
      if ((tag === 'td' || tag === 'th') && i === el.childNodes.length - 1) out += '\t';
    });
    if (/^(p|h[1-6]|pre|blockquote|table|ul|ol)$/.test(tag)) {
      nl();
      out += '\n';
    } else if (block) nl();
  };
  walk(root, false);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function wrapHtml(title: string, body: string) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.6;max-width:820px;margin:2rem auto;padding:0 1rem;color:#1f2328}
img{max-width:100%}pre{background:#f6f8fa;padding:1em;overflow:auto;border-radius:6px}
code{font-family:ui-monospace,Consolas,monospace}table{border-collapse:collapse}td,th{border:1px solid #d0d7de;padding:.35em .7em}
blockquote{border-left:4px solid #d0d7de;margin:0;padding-left:1em;color:#59636e}
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

/* ------------------------------------------------------------ input → HTML */

async function toHtml(file: File, from: string): Promise<{ body: string; title: string }> {
  const fallback = baseName(file.name);
  switch (from) {
    case 'docx': {
      const mammoth = await import('mammoth');
      const res = await mammoth.convertToHtml(
        { arrayBuffer: await file.arrayBuffer() },
        { styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"] },
      );
      return { body: res.value, title: fallback };
    }
    case 'md': {
      const { marked } = await import('marked');
      const html = await marked.parse(await file.text(), { gfm: true });
      const doc = sanitize(html);
      return { body: doc.body.innerHTML, title: titleFrom(doc, fallback) };
    }
    case 'html': {
      const doc = sanitize(await file.text());
      return { body: doc.body.innerHTML, title: titleFrom(doc, fallback) };
    }
    case 'txt': {
      const text = (await file.text()).replace(/\r\n?/g, '\n');
      const body = text
        .split(/\n{2,}/)
        .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
        .join('\n');
      return { body, title: fallback };
    }
  }
  throw new ConvertError(`Unsupported input ${from}`);
}

/* ------------------------------------------------------------ HTML → outputs */

async function htmlToMarkdown(body: string): Promise<string> {
  const TurndownService = (await import('turndown')).default;
  const { gfm } = await import('turndown-plugin-gfm');
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  td.use(gfm);
  // GFM tables need a header row: promote the first row of header-less tables (typical for Word).
  const doc = sanitize(body);
  doc.querySelectorAll('table').forEach((table) => {
    if (table.querySelector('th')) return;
    const first = table.querySelector('tr');
    first?.querySelectorAll('td').forEach((td) => {
      const th = doc.createElement('th');
      th.innerHTML = td.innerHTML;
      td.replaceWith(th);
    });
  });
  // Paragraphs inside cells would break the single-line table syntax.
  doc.querySelectorAll('td p, th p').forEach((p) => p.replaceWith(...Array.from(p.childNodes), ' '));
  return td.turndown(doc.body.innerHTML).trim() + '\n';
}

/** Make sure every image is a PNG/JPEG data URI (what pdfmake/docx can embed) and know its size. */
async function normalizeImages(doc: Document): Promise<void> {
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('data:image/')) {
      // Never fetch remote resources: everything stays local.
      img.replaceWith(doc.createTextNode(img.getAttribute('alt') ?? ''));
      continue;
    }
    try {
      const el = new Image();
      el.src = src;
      await el.decode();
      let data = src;
      if (!/^data:image\/(png|jpe?g);/i.test(src)) {
        const c = document.createElement('canvas');
        c.width = el.naturalWidth;
        c.height = el.naturalHeight;
        c.getContext('2d')!.drawImage(el, 0, 0);
        data = c.toDataURL('image/png');
      }
      img.setAttribute('src', data);
      img.setAttribute('data-w', String(el.naturalWidth));
      img.setAttribute('data-h', String(el.naturalHeight));
    } catch {
      img.remove();
    }
  }
}

async function htmlToPdf(body: string, title: string): Promise<Blob> {
  const doc = sanitize(body);
  await normalizeImages(doc);
  const maxW = 495; // A4 width minus margins, in pt
  doc.querySelectorAll('img').forEach((img) => {
    const w = Number(img.getAttribute('data-w')) * 0.75;
    const attrW = Number(img.getAttribute('width')) || w;
    img.setAttribute('width', String(Math.min(attrW, maxW)));
    img.removeAttribute('height');
  });
  const [{ default: htmlToPdfmake }, pdfMakeMod, vfsMod] = await Promise.all([
    import('html-to-pdfmake'),
    import('pdfmake/build/pdfmake'),
    import('pdfmake/build/vfs_fonts'),
  ]);
  const pdfMake = (pdfMakeMod as any).default ?? pdfMakeMod;
  const vfs = (vfsMod as any).default ?? vfsMod;
  pdfMake.addVirtualFileSystem(vfs);
  const content = htmlToPdfmake(doc.body.innerHTML, {
    window,
    removeExtraBlanks: true,
    defaultStyles: {
      h1: { fontSize: 22, bold: true, marginBottom: 6 },
      h2: { fontSize: 18, bold: true, marginBottom: 5 },
      h3: { fontSize: 15, bold: true, marginBottom: 4 },
      h4: { fontSize: 13, bold: true, marginBottom: 4 },
      pre: { background: '#f3f4f6', marginBottom: 6, preserveLeadingSpaces: true },
      code: { background: '#f3f4f6' },
      th: { bold: true, fillColor: '#eef1f4' },
    },
  });
  const pdf = pdfMake.createPdf({
    info: { title },
    pageSize: 'A4',
    pageMargins: [50, 50, 50, 50],
    content,
    defaultStyle: { fontSize: 11, lineHeight: 1.25 },
  });
  return pdf.getBlob();
}

async function htmlToDocx(body: string, title: string): Promise<Blob> {
  const d = await import('docx');
  const doc = sanitize(body);
  await normalizeImages(doc);

  type Fmt = { bold?: boolean; italics?: boolean; underline?: boolean; strike?: boolean; code?: boolean; link?: string };
  type Inline = InstanceType<typeof d.TextRun> | InstanceType<typeof d.ImageRun> | InstanceType<typeof d.ExternalHyperlink>;
  const headings = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4, d.HeadingLevel.HEADING_5, d.HeadingLevel.HEADING_6];
  let listInstance = 0;

  const run = (text: string, f: Fmt) =>
    new d.TextRun({
      text,
      bold: f.bold,
      italics: f.italics,
      underline: f.underline || f.link ? {} : undefined,
      strike: f.strike,
      font: f.code ? 'Consolas' : undefined,
      color: f.link ? '0563C1' : undefined,
      shading: f.code ? { type: d.ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' } : undefined,
    });

  const imageRun = (img: Element) => {
    const src = img.getAttribute('src') ?? '';
    const m = /^data:image\/(png|jpe?g);base64,(.*)$/i.exec(src);
    if (!m) return null;
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    let w = Number(img.getAttribute('data-w')) || 300;
    let h = Number(img.getAttribute('data-h')) || 200;
    if (w > 600) {
      h = Math.round((h * 600) / w);
      w = 600;
    }
    return new d.ImageRun({ type: m[1].toLowerCase() === 'png' ? 'png' : 'jpg', data: bytes, transformation: { width: w, height: h } });
  };

  const inlines = (node: Node, f: Fmt, pre = false): Inline[] => {
    const out: Inline[] = [];
    node.childNodes.forEach((c) => {
      if (c.nodeType === Node.TEXT_NODE) {
        let t = c.textContent ?? '';
        if (!pre) t = t.replace(/\s+/g, ' ');
        if (!t) return;
        if (pre) {
          t.split('\n').forEach((line, i) => {
            if (i > 0) out.push(new d.TextRun({ text: '', break: 1 }));
            if (line) out.push(run(line, f));
          });
        } else out.push(run(t, f));
        return;
      }
      if (c.nodeType !== Node.ELEMENT_NODE) return;
      const el = c as Element;
      const tag = el.tagName.toLowerCase();
      if (tag === 'br') return void out.push(new d.TextRun({ text: '', break: 1 }));
      if (tag === 'img') {
        const r = imageRun(el);
        if (r) out.push(r);
        return;
      }
      if (BLOCK.has(tag)) return; // handled by block walker
      const nf: Fmt = { ...f };
      if (tag === 'b' || tag === 'strong') nf.bold = true;
      if (tag === 'i' || tag === 'em') nf.italics = true;
      if (tag === 'u' || tag === 'ins') nf.underline = true;
      if (tag === 's' || tag === 'del' || tag === 'strike') nf.strike = true;
      if (tag === 'code' || tag === 'kbd' || tag === 'samp') nf.code = true;
      const href = tag === 'a' ? el.getAttribute('href') : null;
      if (href && /^(https?:|mailto:)/i.test(href)) {
        nf.link = href;
        out.push(new d.ExternalHyperlink({ link: href, children: inlines(el, nf, pre) as InstanceType<typeof d.TextRun>[] }));
      } else out.push(...inlines(el, nf, pre));
    });
    return out;
  };

  const hasBlockChild = (el: Element) => Array.from(el.children).some((c) => BLOCK.has(c.tagName.toLowerCase()));

  type Block = InstanceType<typeof d.Paragraph> | InstanceType<typeof d.Table>;
  const blocks = (node: Element, ctx: { indent?: number; list?: { ordered: boolean; level: number; instance: number } } = {}): Block[] => {
    const out: Block[] = [];
    let pending: Node[] = [];
    const flushInline = () => {
      if (!pending.length) return;
      const holder = doc.createElement('span');
      pending.forEach((n) => holder.appendChild(n.cloneNode(true)));
      pending = [];
      const children = inlines(holder, {});
      if (!children.length || !holder.textContent?.trim() && !holder.querySelector('img')) return;
      out.push(new d.Paragraph({ children, indent: ctx.indent ? { left: ctx.indent } : undefined }));
    };

    node.childNodes.forEach((c) => {
      if (c.nodeType !== Node.ELEMENT_NODE || !BLOCK.has((c as Element).tagName.toLowerCase())) {
        pending.push(c);
        return;
      }
      flushInline();
      const el = c as Element;
      const tag = el.tagName.toLowerCase();
      const indent = ctx.indent ? { left: ctx.indent } : undefined;
      if (/^h[1-6]$/.test(tag)) {
        out.push(new d.Paragraph({ heading: headings[Number(tag[1]) - 1], children: inlines(el, {}), indent }));
      } else if (tag === 'pre') {
        out.push(new d.Paragraph({ children: inlines(el, { code: true }, true), indent, shading: { type: d.ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' } }));
      } else if (tag === 'hr') {
        out.push(new d.Paragraph({ thematicBreak: true, children: [] }));
      } else if (tag === 'blockquote') {
        out.push(...blocks(el, { ...ctx, indent: (ctx.indent ?? 0) + 720 }));
      } else if (tag === 'ul' || tag === 'ol') {
        const level = ctx.list ? Math.min(ctx.list.level + 1, 8) : 0;
        const instance = tag === 'ol' ? ++listInstance : 0;
        Array.from(el.children).forEach((li) => {
          const list = { ordered: tag === 'ol', level, instance };
          const own: Node[] = [];
          const nested: Element[] = [];
          li.childNodes.forEach((n) => {
            const t = n.nodeType === Node.ELEMENT_NODE ? (n as Element).tagName.toLowerCase() : '';
            if (t === 'ul' || t === 'ol') nested.push(n as Element);
            else own.push(n);
          });
          const holder = doc.createElement('div');
          own.forEach((n) => holder.appendChild(n.cloneNode(true)));
          const paragraphs = hasBlockChild(holder) ? Array.from(holder.children).map((x) => inlines(x, {})) : [inlines(holder, {})];
          paragraphs.forEach((children, i) => {
            out.push(
              new d.Paragraph({
                children,
                ...(i === 0
                  ? list.ordered
                    ? { numbering: { reference: 'ordered', level, instance } }
                    : { bullet: { level } }
                  : { indent: { left: 720 * (level + 1) } }),
              }),
            );
          });
          nested.forEach((n) => {
            const wrap = doc.createElement('div');
            wrap.appendChild(n.cloneNode(true));
            out.push(...blocks(wrap, { ...ctx, list }));
          });
        });
      } else if (tag === 'table') {
        const rows = Array.from(el.querySelectorAll('tr'));
        const cols = Math.max(1, ...rows.map((r) => r.children.length));
        if (rows.length) {
          out.push(
            new d.Table({
              width: { size: 100, type: d.WidthType.PERCENTAGE },
              rows: rows.map(
                (tr) =>
                  new d.TableRow({
                    tableHeader: tr.parentElement?.tagName.toLowerCase() === 'thead',
                    children: Array.from({ length: cols }, (_, i) => {
                      const cell = tr.children[i];
                      const isTh = cell?.tagName.toLowerCase() === 'th';
                      return new d.TableCell({
                        shading: isTh ? { type: d.ShadingType.CLEAR, fill: 'EEF1F4', color: 'auto' } : undefined,
                        children: [new d.Paragraph({ children: cell ? inlines(cell, { bold: isTh }) : [] })],
                      });
                    }),
                  }),
              ),
            }),
          );
          out.push(new d.Paragraph({ children: [] }));
        }
      } else if (tag === 'tr' || tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
        // stray table parts: treat as text
        out.push(new d.Paragraph({ children: inlines(el, {}) }));
      } else if (hasBlockChild(el)) {
        out.push(...blocks(el, ctx));
      } else {
        const children = inlines(el, {});
        if (children.length) out.push(new d.Paragraph({ children, indent }));
      }
    });
    flushInline();
    return out;
  };

  const children = blocks(doc.body);
  const document_ = new d.Document({
    title,
    creator: 'PolyConvert',
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    numbering: {
      config: [
        {
          reference: 'ordered',
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: [d.LevelFormat.DECIMAL, d.LevelFormat.LOWER_LETTER, d.LevelFormat.LOWER_ROMAN][level % 3],
            text: `%${level + 1}.`,
            alignment: d.AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: children.length ? children : [new d.Paragraph('')] }],
  });
  return d.Packer.toBlob(document_);
}

/* ------------------------------------------------------------ PDF input */

async function loadPdf(file: File) {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pdf = await task.promise;
  return Object.assign(pdf, { close: () => task.destroy() });
}

async function pdfToText(file: File, progress: Progress): Promise<string> {
  const pdf = await loadPdf(file);
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    let s = '';
    for (const item of tc.items) {
      if ('str' in item) {
        s += item.str;
        if (item.hasEOL) s += '\n';
      }
    }
    pages.push(s.trim());
    progress(i / pdf.numPages);
  }
  await pdf.close();
  return pages.join('\n\n\f\n\n') + '\n';
}

async function pdfToImages(file: File, to: string, o: Options, progress: Progress): Promise<OutFile[]> {
  const pdf = await loadPdf(file);
  const out: OutFile[] = [];
  const base = baseName(file.name);
  const digits = String(pdf.numPages).length;
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: o.pdfDpi / 72 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    const blob = await encodeCanvas(canvas, to, o);
    const suffix = pdf.numPages > 1 ? `-page${String(i).padStart(digits, '0')}` : '';
    out.push({ name: `${base}${suffix}.${to}`, blob });
    page.cleanup();
    progress(i / pdf.numPages, `${i}/${pdf.numPages}`);
  }
  await pdf.close();
  return out;
}

/* ------------------------------------------------------------ converter */

export const documentConverter: Converter = {
  targets(from) {
    if (from === 'pdf') return PDF_OUTPUTS;
    if (TEXT_INPUTS.includes(from)) return TEXT_OUTPUTS.filter((t) => t !== from);
    return [];
  },
  async convert(file, from, to, o, progress) {
    const base = baseName(file.name);
    if (from === 'pdf') {
      if (to === 'txt') {
        const text = await pdfToText(file, progress);
        return [{ name: `${base}.txt`, blob: new Blob([text], { type: 'text/plain;charset=utf-8' }) }];
      }
      return pdfToImages(file, to, o, progress);
    }
    progress(0.15);
    const { body, title } = await toHtml(file, from);
    progress(0.5);
    let blob: Blob;
    switch (to) {
      case 'html':
        blob = new Blob([wrapHtml(title, body)], { type: 'text/html;charset=utf-8' });
        break;
      case 'md':
        blob = new Blob([await htmlToMarkdown(body)], { type: 'text/markdown;charset=utf-8' });
        break;
      case 'txt':
        blob = new Blob([htmlToText(sanitize(body).body)], { type: 'text/plain;charset=utf-8' });
        break;
      case 'pdf':
        blob = await htmlToPdf(body, title);
        break;
      case 'docx':
        blob = await htmlToDocx(body, title);
        break;
      default:
        throw new ConvertError(`Unsupported target ${to}`);
    }
    return [{ name: `${base}.${to}`, blob }];
  },
};

