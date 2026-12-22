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
