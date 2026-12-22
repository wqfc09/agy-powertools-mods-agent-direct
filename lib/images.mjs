import { openSync, closeSync, readFileSync, readSync, statSync } from 'node:fs';
import { extname, isAbsolute, resolve } from 'node:path';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_COUNT = 8;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

const EXT_TO_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
});

function makeImageError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function detectImageMimeType(buf, filePath = '') {
  if (Buffer.isBuffer(buf) && buf.length >= 12) {
    if (
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
    ) {
      return 'image/png';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
      return 'image/gif';
    }
    if (
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
      && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  const ext = extname(String(filePath || '')).toLowerCase();
  return EXT_TO_MIME[ext] || '';
}

function readHeaderBytes(filePath, count = 16) {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(count);
    const bytesRead = readSync(fd, buf, 0, count, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

export function resolveImageEntries(rawImages, cwd = process.cwd()) {
  if (rawImages === undefined || rawImages === null) return [];
  if (!Array.isArray(rawImages)) {
    throw makeImageError('invalid-image', 'images must be an array of local file paths');
  }
  if (rawImages.length > MAX_IMAGE_COUNT) {
    throw makeImageError('invalid-image', `At most ${MAX_IMAGE_COUNT} image attachments are allowed per turn`);
  }
  const baseDir = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : process.cwd();
  const entries = [];
  for (const item of rawImages) {
    if (typeof item !== 'string' || !item.trim() || CONTROL_CHARS_RE.test(item)) {
      throw makeImageError('invalid-image', 'Each image entry must be a valid local file path');
    }
    const clean = item.trim();
    const absPath = isAbsolute(clean) ? resolve(clean) : resolve(baseDir, clean);
    let st;
    try {
      st = statSync(absPath);
    } catch {
      throw makeImageError('invalid-image', `Image file not found: ${absPath}`);
    }
    if (!st.isFile()) {
      throw makeImageError('invalid-image', `Image path is not a regular file: ${absPath}`);
    }
    if (st.size <= 0) {
      throw makeImageError('invalid-image', `Image file is empty: ${absPath}`);
    }
    if (st.size > MAX_IMAGE_BYTES) {
      throw makeImageError('invalid-image', `Image file exceeds ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB limit: ${absPath}`);
    }
    const header = readHeaderBytes(absPath, 16);
    const mimeType = detectImageMimeType(header, absPath);
    if (!mimeType) {
      throw makeImageError('unsupported-image-format', `Unsupported image format (expected PNG, JPEG, GIF, or WebP): ${absPath}`);
    }
    entries.push({ path: absPath, size: st.size, mimeType });
  }
  return entries;
}

export function buildCodexUserInput(text, rawImages, cwd = process.cwd()) {
  const images = resolveImageEntries(rawImages, cwd);
  const items = [];
  const textStr = typeof text === 'string' ? text : '';
  if (textStr.length > 0 || images.length === 0) {
    items.push({ type: 'text', text: textStr });
  }
  for (const img of images) {
    items.push({ type: 'localImage', path: img.path });
  }
  return items;
}

export function loadPiImageContents(rawImages, cwd = process.cwd()) {
  const entries = resolveImageEntries(rawImages, cwd);
  return entries.map(entry => {
    const bytes = readFileSync(entry.path);
    const mimeType = detectImageMimeType(bytes, entry.path) || entry.mimeType;
    return {
      type: 'image',
      data: bytes.toString('base64'),
      mimeType
    };
  });
}
