# Hidden photo data

Photos carry data that is not visible in the picture: where and when they were
taken, the camera and its serial number, the author, previews and sometimes a
short video clip.

| Tool | What happens to it |
| --- | --- |
| Remove hidden photo data | Shown and removed: everything, or only the location. |
| Convert, make smaller, edit | Kept in JPG, PNG and WebP, unless **Remove hidden data** is ticked. AVIF, TIFF, GIF, BMP and ICO results do not have it, and the app says so. |
| Images to PDF, merge | Left out of the PDF. |

## Removing

The data is cut out of the file, or overwritten in HEIC and AVIF files. The picture
is neither decoded nor compressed again, so it stays exactly the same. Rotation and
colour profile are kept because the picture would look wrong without them. Every
result is read again before it is offered; a file that cannot be cleaned
completely is left out with a message.

- Removing everything also removes the extra brightness layer of HDR photos in JPG
  files. They then look like normal photos on HDR screens.
- "Only the location" keeps the camera maker's own notes. Their format is secret,
  so it cannot be ruled out that some camera writes a location there. Removing
  everything removes them, too.
- What can be seen in the picture, such as a street sign, stays of course.

## Keeping

A converted photo is drawn anew, so its data is taken over with corrections:
upright, new size, sRGB colours. Old previews are left out, because they could
still show what was cut off or pixelated. Data in TIFF originals and IPTC data in
PNG and WebP results are not taken over.
