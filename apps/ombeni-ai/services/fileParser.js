const path = require('path');
const mammoth = require('mammoth');
// The library itself, not pdf-parse's index.js, which runs a debug self-test
// (reading a sample PDF that isn't shipped) whenever it can't see a parent module.
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const SUPPORTED = ['.txt', '.md', '.docx', '.pdf'];

/**
 * Extracts plain text from an uploaded file (multer memory-storage file object).
 */
// A PDF starts with "%PDF-"; a .docx is a ZIP archive ("PK\x03\x04"). Checked so a
// renamed file (an .exe called notes.pdf) is refused before any parser touches it.
function documentSignatureOk(ext, buffer) {
  const b = buffer || Buffer.alloc(0);
  if (ext === '.pdf') return b.length > 5 && b.subarray(0, 5).toString('latin1') === '%PDF-';
  if (ext === '.docx') return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  return true;
}

async function extractText(file) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!documentSignatureOk(ext, file.buffer)) {
    throw new Error(`That file isn't a real ${ext.slice(1).toUpperCase()} file`);
  }

  if (ext === '.docx') {
    const result = await mammoth.extractRawText({ buffer: file.buffer });
    return result.value.trim();
  }

  if (ext === '.pdf') {
    const result = await pdfParse(file.buffer);
    return result.text.trim();
  }

  if (ext === '.txt' || ext === '.md' || ext === '') {
    return file.buffer.toString('utf-8').trim();
  }

  throw new Error(`Unsupported file type "${ext}". Upload one of: ${SUPPORTED.join(', ')}`);
}

// Images the work check can look at (screenshots, photos, designs).
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

// What the file's first bytes say it is, so a renamed file isn't trusted by its name.
function sniffImage(buffer) {
  const b = buffer || Buffer.alloc(0);
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const isImageName = (name) => Object.prototype.hasOwnProperty.call(IMAGE_TYPES, path.extname(name || '').toLowerCase());

/**
 * { buffer, mimetype } for an image file, null for anything that isn't named
 * as an image. Throws if it's named as one but isn't really, or is too big.
 */
function imageOf({ originalname, buffer }) {
  if (!isImageName(originalname)) return null;
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('That image is over 15 MB');
  const mimetype = sniffImage(buffer);
  if (!mimetype) throw new Error('That file isn\'t a readable PNG, JPG, WebP or GIF image');
  return { buffer, mimetype };
}

// Everything the work check accepts: documents and images.
const WORK_SUPPORTED = [...SUPPORTED, ...Object.keys(IMAGE_TYPES)];

module.exports = { extractText, documentSignatureOk, SUPPORTED, imageOf, isImageName, sniffImage, WORK_SUPPORTED };
