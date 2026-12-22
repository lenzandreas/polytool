// Builds test PDFs that hide secrets in many places a careless tool would leak.
import { PDFDocument, PDFName, PDFOperator, PDFOperatorNames, PDFString, StandardFonts, degrees } from 'pdf-lib';

export const SECRETS = {
  page1: 'SECRETALPHA123',
  page3: 'SECRETGAMMA789',
  title: 'SECRETTITLE',
  attachment: 'SECRETATTACH',
};

export async function makeSample(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(SECRETS.title);
  doc.setAuthor('Max Mustermann');
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const p1 = doc.addPage([595, 842]);
  p1.drawText('PUBLIC TEXT ONE', { x: 50, y: 760, size: 18, font });
  p1.drawText(SECRETS.page1, { x: 50, y: 700, size: 18, font });
  p1.drawText('mail: max@example.com', { x: 50, y: 650, size: 14, font });

  const p2 = doc.addPage([595, 842]);
  p2.drawText('PAGE TWO STAYS', { x: 50, y: 760, size: 18, font });

  const p3 = doc.addPage([842, 595]);
  p3.drawText(SECRETS.page3, { x: 50, y: 500, size: 18, font });

  const p4 = doc.addPage([595, 842]);
  p4.setRotation(degrees(90));
  p4.drawText('ROTATED PAGE', { x: 50, y: 760, size: 18, font });

  // A link on page 2 that points to page 3. Copying page 2 naively would
  // drag page 3 (and its secret) into the output.
  const link = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [50, 700, 300, 730],
      Border: [0, 0, 0],
      Dest: [p3.ref, 'Fit'],
    }),
  );
  p2.node.set(PDFName.of('Annots'), doc.context.obj([link]));
  // Private application data on page 2 that should not survive.
  p2.node.set(PDFName.of('PieceInfo'), doc.context.obj({ X: PDFString.of(SECRETS.page3) }));

  await doc.attach(new TextEncoder().encode(SECRETS.attachment), 'secret.txt', { mimeType: 'text/plain' });
  return doc.save({ useObjectStreams: false });
}

export const SCAN_TEXT = 'SCANNED TEXT LAYER';

/**
 * A "scanned" document: page 1 holds a 1200 × 1600 RGB picture (Flate,
 * PNG predictor) drawn at 4 × 5.33 inches, i.e. 300 dpi, under an
 * invisible text layer like OCR software writes. Page 2 holds the same
 * picture twice, once small, once inside a form XObject at full page
 * width. If `jpeg` is given, page 3 shows it at 2 inches wide.
 */
export async function makeScan(jpeg?: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [w, h] = [1200, 1600];
  // PNG predictor "Up" on every row: a smooth gradient with some texture.
  const rowBytes = w * 3;
  const raw = new Uint8Array(h * (rowBytes + 1));
  for (let y = 0; y < h; y++) {
    const row = y * (rowBytes + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const o = row + 1 + x * 3;
      const noise = (x * 7919 + y * 104729) % 23;
      raw[o] = (x / w) * 200 + noise;
      raw[o + 1] = (y / h) * 200 + noise;
      raw[o + 2] = 120 + ((x ^ y) & 31);
    }
  }
  const { zlibSync } = await import('fflate');
  const image = doc.context.register(
    doc.context.stream(zlibSync(raw), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: w,
      Height: h,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 15, Colors: 3, Columns: w, BitsPerComponent: 8 },
    }),
  );

  const p1 = doc.addPage([595, 842]);
  p1.node.setXObject(PDFName.of('Im0'), image);
  p1.pushOperators(...ops('q 288 0 0 384 50 400 cm /Im0 Do Q'));
  p1.drawText(SCAN_TEXT, { x: 60, y: 380, size: 12, font, opacity: 0 });

  const form = doc.context.register(
    doc.context.stream(new TextEncoder().encode('q 1 0 0 1.333 0 0 cm /Im0 Do Q'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 1, 1.333],
      Matrix: [495, 0, 0, 495, 0, 0],
      Resources: { XObject: { Im0: image } },
    }),
  );
  const p2 = doc.addPage([595, 842]);
  p2.node.setXObject(PDFName.of('Im0'), image);
  p2.node.setXObject(PDFName.of('Fm0'), form);
  p2.pushOperators(...ops('q 72 0 0 96 50 700 cm /Im0 Do Q q 1 0 0 1 50 20 cm /Fm0 Do Q'));

  if (jpeg) {
    const img = await doc.embedJpg(jpeg);
    const p3 = doc.addPage([595, 842]);
    p3.drawImage(img, { x: 50, y: 400, width: 144, height: (144 * img.height) / img.width });
  }
  return doc.save();
}

/** A form with every kind of field, a second page that is turned, and an empty signature field. */
export async function makeForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const second = doc.addPage([595, 842]);
  second.setRotation(degrees(90));
  const form = doc.getForm();
  const label = (text: string, y: number) => page.drawText(text, { x: 50, y, size: 10, font });
  const textField = (name: string, y: number, height = 20) => {
    label(name, y + 5);
    const field = form.createTextField(name);
    field.addToPage(page, { x: 150, y, width: 300, height, borderWidth: 0.5 });
    field.setFontSize(11);
    return field;
  };
  textField('Name', 760);
  textField('Ort', 730);
  textField('Bemerkung', 650, 60).enableMultiline();
  textField('Kundennummer', 620).setText('4711');
  form.getTextField('Kundennummer').enableReadOnly();
  label('AGB', 595);
  form.createCheckBox('AGB').addToPage(page, { x: 150, y: 590, width: 14, height: 14 });
  label('Zahlung', 565);
  const pay = form.createRadioGroup('Zahlung');
  pay.addOptionToPage('Rechnung', page, { x: 150, y: 560, width: 14, height: 14 });
  pay.addOptionToPage('Lastschrift', page, { x: 200, y: 560, width: 14, height: 14 });
  label('Land', 535);
  const land = form.createDropdown('Land');
  land.setOptions(['Deutschland', 'Österreich', 'Schweiz']);
  land.addToPage(page, { x: 150, y: 530, width: 150, height: 20, borderWidth: 0.5 });
  land.setFontSize(11);
  label('Unterschrift', 460);
  const widget = doc.context.register(
    doc.context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('Unterschrift'), Rect: [150, 440, 350, 490], F: 4, P: page.ref }),
  );
  page.node.addAnnot(widget);
  form.acroForm.addField(widget);
  return doc.save();
}

/** pdf-lib has no API for raw content; an operator named after the whole snippet writes it verbatim. */
function ops(code: string): PDFOperator[] {
  return [PDFOperator.of(code as PDFOperatorNames)];
}
