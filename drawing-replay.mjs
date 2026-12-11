const drawingTools = ['brush', 'eraser', 'line', 'rectangle', 'ellipse', 'triangle', 'text', 'bucket'];
const shapes = ['rectangle', 'ellipse', 'triangle'];
export const replayLimits = { commands: 450, points: 6500 };
export const textSizeOffset = 25;

export function validReplay(replay) {
  if (!replay || replay.width !== 720 || ![450, 576].includes(replay.height) ||
      !Array.isArray(replay.commands) || !replay.commands.length || replay.commands.length > replayLimits.commands) return false;
  let pointCount = 0;
  return replay.commands.every(command => {
    if (!Array.isArray(command)) return false;
    const [tool, color, width, fill, points, text] = command;
    if (tool === 'clear') return command.length === 1;
    if (!drawingTools.includes(tool) || typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color) ||
        !Number.isInteger(width) || width < 1 || width > 48 || typeof fill !== 'boolean' || !Array.isArray(points)) return false;
    const freehand = tool === 'brush' || tool === 'eraser';
    if (!points.length || (!freehand && points.length !== (tool === 'text' || tool === 'bucket' ? 1 : 2))) return false;
    if (tool === 'text' ? command.length !== 6 || typeof text !== 'string' || !text.trim() || text.length > 80 : command.length !== 5) return false;
    pointCount += points.length;
    return pointCount <= replayLimits.points && points.every(point => Array.isArray(point) && point.length === 2 &&
      point.every(value => Number.isFinite(value) && Math.abs(value) <= 4096));
  });
}

export function floodFill(target, point, color) {
  const { width, height } = target.canvas;
  const x = Math.floor(point[0]), y = Math.floor(point[1]);
  if (x < 0 || y < 0 || x >= width || y >= height) return false;
  const image = target.getImageData(0, 0, width, height);
  const pixels = image.data;
  const start = y * width + x;
  const hex = Number.parseInt(color.slice(1), 16);
  const red = hex >> 16, green = (hex >> 8) & 255, blue = hex & 255;
  const [r, g, b, a] = pixels.subarray(start * 4, start * 4 + 4);
  if (r === red && g === green && b === blue && a === 255) return false;
  const queue = new Uint32Array(width * height);
  const visited = new Uint8Array(width * height);
  let tail = 0;
  function add(index) {
    if (visited[index]) return;
    visited[index] = 1;
    const at = index * 4;
    if (Math.abs(pixels[at] - r) > 30 || Math.abs(pixels[at + 1] - g) > 30 ||
        Math.abs(pixels[at + 2] - b) > 30 || Math.abs(pixels[at + 3] - a) > 30) return;
    queue[tail++] = index;
    pixels[at] = red; pixels[at + 1] = green; pixels[at + 2] = blue; pixels[at + 3] = 255;
  }
  add(start);
  for (let head = 0; head < tail; head++) {
    const index = queue[head], column = index % width;
    if (column > 0) add(index - 1);
    if (column + 1 < width) add(index + 1);
    if (index >= width) add(index - width);
    if (index + width < queue.length) add(index + width);
  }
  target.putImageData(image, 0, 0);
  return true;
}

export function paintDrawing(target, [tool, color, width, fill, points, text], from = 0, to = points?.length ?? 0) {
  if (tool === 'clear') {
    target.clearRect(0, 0, target.canvas.width, target.canvas.height);
    return;
  }
  if (tool === 'bucket') {
    floodFill(target, points[0], color);
    return;
  }
  const [[x, y], [endX, endY] = points[0]] = points;
  target.save();
  target.strokeStyle = target.fillStyle = color;
  target.lineWidth = width;
  target.lineCap = target.lineJoin = 'round';
  if (tool === 'eraser') target.globalCompositeOperation = 'destination-out';
  if (tool === 'text') {
    target.font = '700 ' + (textSizeOffset + width) + 'px "Rubik Display", system-ui, sans-serif';
    target.textBaseline = 'middle';
    target.textAlign = 'center';
    target.fillText(text, x, y, target.canvas.width - 8);
  } else if (tool === 'brush' || tool === 'eraser') {
    for (let i = from; i < to; i++) {
      const [left, top] = points[Math.max(0, i - 1)];
      const [right, bottom] = points[i];
      target.beginPath();
      target.moveTo(left, top);
      target.lineTo(right + .01, bottom);
      target.stroke();
    }
  } else {
    target.beginPath();
    const dx = endX - x;
    const dy = endY - y;
    if (tool === 'rectangle') target.rect(x, y, dx, dy);
    else if (tool === 'ellipse') {
      target.ellipse(x + dx / 2, y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
    } else if (tool === 'triangle') {
      target.moveTo(x + dx / 2, y);
      target.lineTo(endX, endY);
      target.lineTo(x, endY);
      target.closePath();
    } else {
      target.moveTo(x, y);
      target.lineTo(endX + .01, endY);
    }
    if (fill && shapes.includes(tool)) target.fill();
    target.stroke();
  }
  target.restore();
}
