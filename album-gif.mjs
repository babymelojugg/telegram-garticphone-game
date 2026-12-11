const width = 480;
const height = 360;
const palette = Uint8Array.from({ length: 768 }, (_, i) => {
  const color = Math.floor(i / 3);
  return [Math.round((color >> 5) * 255 / 7), Math.round(((color >> 2) & 7) * 255 / 7),
    (color & 3) * 85][i % 3];
});

export function encodeGif(frames, w = width, h = height) {
  const parts = [];
  const bytes = (...values) => parts.push(Uint8Array.of(...values));
  bytes(71, 73, 70, 56, 57, 97, w & 255, w >> 8, h & 255, h >> 8, 247, 0, 0);
  parts.push(palette);
  bytes(33, 255, 11, 78, 69, 84, 83, 67, 65, 80, 69, 50, 46, 48, 3, 1, 0, 0, 0);
  for (const { pixels, delay } of frames) {
    bytes(33, 249, 4, 4, delay & 255, delay >> 8, 0, 0);
    bytes(44, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 8);
    // Reset before the dictionary grows beyond 9 bits.
    const packed = new Uint8Array(Math.ceil((pixels.length + Math.ceil(pixels.length / 250) + 1) * 9 / 8));
    let offset = 0;
    let bits = 0;
    let word = 0;
    function write(code) {
      word |= code << bits;
      bits += 9;
      while (bits >= 8) {
        packed[offset++] = word & 255;
        word >>= 8;
        bits -= 8;
      }
    }
    for (let i = 0; i < pixels.length; i++) {
      if (i % 250 === 0) write(256);
      write(pixels[i]);
    }
    write(257);
    if (bits) packed[offset++] = word;
    for (let i = 0; i < offset; i += 255) {
      const block = packed.subarray(i, Math.min(offset, i + 255));
      bytes(block.length);
      parts.push(block);
    }
    bytes(0);
  }
  bytes(59);
  return new Blob(parts, { type: 'image/gif' });
}

function wrap(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = '';
    }
    if (ctx.measureText(word).width <= maxWidth) {
      line = line ? line + ' ' + word : word;
      continue;
    }
    for (const letter of word) {
      if (ctx.measureText(line + letter).width > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += letter;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export async function makeAlbumGif(moves) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const frames = [];
  for (const [index, move] of moves.entries()) {
    ctx.fillStyle = '#291640';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#c5ff99';
    ctx.font = 'bold 19px system-ui';
    ctx.fillText('Испорченный телефон', 20, 31);
    ctx.textAlign = 'right';
    ctx.fillText((index + 1) + '/' + moves.length, width - 20, 31);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff8e8';
    ctx.fillRect(18, 50, width - 36, 263);
    if (move.kind === 'drawing' && move.value) {
      const image = new Image();
      image.src = move.value;
      await image.decode();
      const scale = Math.min(428 / image.width, 249 / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      ctx.drawImage(image, (width - w) / 2, 50 + (263 - h) / 2, w, h);
    } else {
      ctx.fillStyle = '#291640';
      const text = move.value || 'Ход пропущен';
      let size = 26;
      ctx.font = 'bold ' + size + 'px system-ui';
      let lines = wrap(ctx, text, 398);
      while (lines.length * size * 1.25 > 225 && size > 16) {
        ctx.font = 'bold ' + --size + 'px system-ui';
        lines = wrap(ctx, text, 398);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const [i, line] of lines.entries()) {
        ctx.fillText(line, width / 2, 181.5 + (i - (lines.length - 1) / 2) * size * 1.25);
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
    ctx.fillStyle = '#fff8e8';
    ctx.font = '16px system-ui';
    ctx.fillText(move.author, 20, 342, width - 40);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) {
      const offset = i * 4;
      pixels[i] = (rgba[offset] & 224) | ((rgba[offset + 1] & 224) >> 3) | (rgba[offset + 2] >> 6);
    }
    frames.push({ pixels, delay: move.kind === 'drawing' ? 210 : 280 });
  }
  return encodeGif(frames);
}
