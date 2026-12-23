# PDF details

## How blackening works and why it cannot be undone

Drawing a black rectangle on top of text is not enough: the text is still in
the file and can be copied out. This tool instead:

1. renders every page that has a box to a picture (150, 200 or 300 dpi),
2. paints the boxes black into that picture, and
3. writes a **new** PDF in which that page is only the picture.

The original text, fonts, vector graphics, images and annotations of a
blackened page are not copied to the output at all, so there is nothing
"under" the black box. The output is a brand-new file, so the original's
metadata, XMP data, bookmarks, attachments, form data, JavaScript and earlier
revisions are not carried over either. Pages without boxes are copied as they
are and stay searchable; links from them to other pages are removed so they
cannot drag a blackened page back into the file. Tick **Flatten all pages**
to turn every page into a picture.

Things to keep in mind:

- Text search finds text, not pictures. Scanned pages have no text, so mark
  them by hand. Always look through the pages before saving.
- Blackened pages are no longer selectable or searchable.
- Check the result before you share it.

The browser tests build a PDF with secrets hidden on the page, in the
metadata, in an attachment, in private page data and behind a link, blacken
it through the real user interface, and then search every byte of the result
(including compressed and unreferenced data) to make sure none of them is left.

## How compressing works

Scans are usually stored at 300 dpi or more, far more detail than a screen
or an office printer needs. **Make PDF smaller** looks at every image in the PDF,
works out how large it is drawn on the page, and

1. scales it down if it is stored at a clearly higher resolution than the
   chosen level (Light 200 dpi, Medium 150 dpi, Strong 100 dpi),
2. saves it again as JPEG (quality 85 %, 75 % or 60 %), optionally in greyscale, and
3. keeps the new version only if it is smaller than the original.

Everything else stays as it is: text, a recognised text layer (OCR), fonts,
vector graphics, links, bookmarks, form fields and metadata, so a searchable
scan stays searchable. Some images are left alone on purpose: black-and-white
scans stored as 1-bit images (CCITT fax, JBIG2), which are already small and
would only get blurry as JPEG; CMYK and other print colour spaces; image masks;
and JPEG 2000. If nothing could be made smaller, the tool says so. A digital signature in the file becomes invalid, as with
any change to a signed PDF.

**Merge PDFs**, **Organize PDF pages** and **Images to PDF** have the same option as a
**Compress images** checkbox under *More options* (Light, Medium or
Strong). Phone photos in *Images to PDF* in particular often shrink a lot.

## How scanning works

**Scan documents** turns photos of paper into pages. On phones and tablets, **Take a
photo** opens the camera app; the website itself has no access to the camera. For every photo the tool

1. looks for the four edges of the page,
2. straightens it, working out the real proportions from the perspective (pages
   that are close to A4 become exactly A4), at up to 300 dpi, and
3. makes the paper white, which also removes shadows, and faint writing darker.

If no clear page is found, the whole picture is used and the page is marked. Click a
page to move its corners, or to give it another look than the rest:

| Look | |
| --- | --- |
| White paper, in colour | Stamps, signatures and logos keep their colour. Very pale areas, such as lightly tinted table rows, can turn white. |
| White paper, greyscale | The same without colour. |
| Black and white | One bit per pixel, by far the smallest file. Not for pictures. |
| As photographed | Only cut out and straightened. Best for pictures and glossy pages. |

Good to know:

- Paper that lies on a surface of a different colour is found best.
- Curved pages, for example of a thick book, are not flattened.
- The scan holds none of the photo's hidden data, such as the place it was taken.
- **Make text searchable** does the same as the text recognition below.

## How text recognition works

**Recognise text (OCR)** runs [Tesseract](https://github.com/tesseract-ocr/tesseract)
in the browser. Every page without text is drawn at 300 dpi and read; if that
fails, the page is also tried sideways and upside down. The words are then
written over the page as invisible text, so the PDF looks exactly as before but
can be searched and copied from. Pages that already contain text are left alone,
and so is everything else in the file.

Each line of the invisible text is level even if the scan is slightly tilted,
because PDF readers mix up the letters of tilted lines. Marked text can therefore
sit a little above or below the picture at the ends of a line.

Pages that look like noise or a picture are reported as having no text. Password
protected PDFs can be saved as text, but not as a searchable PDF before the
password is removed.

Another language needs its data in `scripts/copy-assets.mjs` and an entry in
`src/tools/pdf/ocr.ts`.

## Filling in and signing

**Fill in & sign PDF** writes into the real form fields of a PDF (text, ticks,
choices, lists), so they can still be changed later. On PDFs without fields, text,
ticks, crosses and dates can be placed anywhere. Calculations and checks that a
form does with JavaScript are not carried out.

The signature is a **picture** of a signature, drawn or cut out of a photo. That is
enough for many everyday documents, but it is not a qualified electronic signature
(QES), which some contracts require by law. It is kept only while the file is open
and never stored. Someone who receives the PDF could copy the picture, as with any
scanned signature.

Changing a PDF that already carries a digital signature makes that signature
invalid; the tool says so when such a file is opened. Remove the password of a
protected PDF first, see below.

## Passwords

**PDF password** encrypts a PDF with AES-256, the strongest method PDFs offer, or
removes the password. The work is done by [qpdf](https://github.com/qpdf/qpdf),
in the browser like everything else. Before a result is offered, it is opened
again: a protected file must refuse to open without the password, an unlocked one
must open without it.

- The password is not stored anywhere and cannot be recovered. The protection is
  only as good as the password.
- To remove a password you have to know it. Files that open without one and only
  restrict printing, copying or changing can be freed from that directly.
- Such restrictions are only requests to the PDF program. Many ignore them.
- PDF programs from before about 2010 cannot open files with this encryption.
