import QRCode from 'qrcode';

/**
 * QR symbol as one SVG path, for printing labels.
 *
 * Server-side only: the printed sticker is produced by an RSC page, so the
 * symbol ships as vector geometry and stays sharp at any printer resolution.
 * The run-length encoding matches `MfaService.qrMatrix` in the API — one
 * filled subpath per horizontal run of dark modules, integer coordinates —
 * but the error-correction level is higher here: a sticker is scanned through
 * wear, dirt and glare, so 'Q' (25 % recovery) is the printing default.
 */
export function qrSvgPath(
  value: string,
  { margin = 2, errorCorrectionLevel = 'Q' as const } = {},
): { size: number; path: string } {
  const { modules } = QRCode.create(value, { errorCorrectionLevel });
  const { size, data } = modules;

  let path = '';
  for (let row = 0; row < size; row++) {
    let col = 0;
    while (col < size) {
      if (!data[row * size + col]) {
        col++;
        continue;
      }
      const start = col;
      while (col < size && data[row * size + col]) col++;
      const run = col - start;
      path += `M${start + margin} ${row + margin}h${run}v1h-${run}z`;
    }
  }

  return { size: size + margin * 2, path };
}
