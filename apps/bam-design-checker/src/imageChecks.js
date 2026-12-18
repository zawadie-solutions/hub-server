"use strict";
// The checks done by code: real file type, pixel size for the format, and a rough palette comparison.
const sharp = require("sharp");
const { HttpError } = require("./errors");

const MAX_PIXELS = 40_000_000;
const NEAR = 60; // RGB distance at which a pixel counts as a brand colour
const PALETTE_SHARE = 0.4;

async function inspect(buffer) {
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_PIXELS }).metadata();
  } catch {
    throw new HttpError(422, "That file is not a readable PNG or JPG image.", "bad_file");
  }
  if (!["png", "jpeg"].includes(meta.format)) throw new HttpError(422, "Only PNG or JPG images are supported.", "bad_file");
  if (meta.width * meta.height > MAX_PIXELS) throw new HttpError(422, "That image has too many pixels.", "bad_file");
  const turned = (meta.orientation ?? 1) >= 5; // EXIF rotation swaps the sides
  return { mime: `image/${meta.format}`, width: turned ? meta.height : meta.width, height: turned ? meta.width : meta.height };
}

const sizeName = ([w, h]) => `${w}×${h}`;

function sizeResult(format, width, height) {
  const wanted = format.sizes.map(sizeName).join(" or ");
  const base = { id: "size", area: "Format", text: `${format.name} images are ${wanted} pixels.`, required: true, seen: `The image is ${sizeName([width, height])}.` };
  if (format.sizes.some(([w, h]) => w === width && h === height)) return { ...base, outcome: "passed", fix: "" };
  const sameShape = format.sizes.find(([w, h]) => width >= w && Math.abs(width / height / (w / h) - 1) < 0.01);
  if (sameShape) return { ...base, outcome: "warning", fix: `The shape is right. Export at ${sizeName(sameShape)} so the platform does not resize it.` };
  return { ...base, outcome: "fail", fix: `Resize or re-lay out the design to ${wanted}.` };
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Advisory only: photos rarely match brand colours. Returns null when the rules name no colours. */
async function paletteResult(buffer, colors) {
  if (!colors.length) return null;
  const { data, info } = await sharp(buffer, { limitInputPixels: MAX_PIXELS })
    .resize(100, 100, { fit: "inside" }).flatten({ background: "#ffffff" }).toColourspace("srgb").raw()
    .toBuffer({ resolveWithObject: true });
  const palette = colors.map((c) => rgb(c.hex));
  let near = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (palette.some(([r, g, b]) => Math.hypot(data[i] - r, data[i + 1] - g, data[i + 2] - b) <= NEAR)) near++;
  }
  const share = near / (info.width * info.height);
  const passed = share >= PALETTE_SHARE;
  return {
    id: "palette", area: "Colour", text: "The design mostly uses the brand palette.", required: false,
    outcome: passed ? "passed" : "warning",
    seen: `About ${Math.round(share * 100)}% of the image is close to a brand colour.`,
    fix: passed ? "" : "Check backgrounds, shapes and text against the palette on the Rules tab. Photos can lower this figure.",
  };
}

module.exports = { inspect, sizeResult, paletteResult };
