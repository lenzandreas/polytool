import type { Page } from 'playwright';

/** A slightly tilted, noisy JPEG of a few lines of text, drawn by the browser; `turn` in degrees. */
export async function photoOfText(page: Page, lines: string[], turn = 0): Promise<Uint8Array> {
  return new Uint8Array(
    await page.evaluate(
      async ([text, angle]) => {
        const [w, h] = [1100, 130 + text.length * 70];
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext('2d')!;
        g.fillStyle = '#eee';
        g.fillRect(0, 0, w, h);
        g.translate(w / 2, h / 2);
        g.rotate(((angle + 0.7) * Math.PI) / 180);
        g.translate(-w / 2, -h / 2);
        g.fillStyle = '#222';
        g.font = '40px "Liberation Serif", "Times New Roman", serif';
        text.forEach((line, i) => g.fillText(line, 90, 110 + i * 70));
        const pixels = g.getImageData(0, 0, w, h);
        for (let i = 0; i < pixels.data.length; i += 4) {
          const noise = ((i * 7919) % 23) - 11;
          for (let k = 0; k < 3; k++) pixels.data[i + k] += noise;
        }
        g.putImageData(pixels, 0, 0);
        const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
        return [...new Uint8Array(await blob.arrayBuffer())];
      },
      [lines, turn] as const,
    ),
  );
}
