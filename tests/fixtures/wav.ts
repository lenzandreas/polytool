/** A 440 Hz tone at 8 kHz, the sample rate of simple voice recorders. */
export function makeWav(seconds = 1): Uint8Array {
  const rate = 8000;
  const samples = rate * seconds;
  const data = new DataView(new ArrayBuffer(44 + samples * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); data.setUint32(4, 36 + samples * 2, true); str(8, 'WAVEfmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  str(36, 'data'); data.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) data.setInt16(44 + i * 2, Math.sin((i / rate) * 440 * 2 * Math.PI) * 12000, true);
  return new Uint8Array(data.buffer);
}
