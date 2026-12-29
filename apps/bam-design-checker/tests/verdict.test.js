import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import verdictMod from '../src/verdict.js';
import imageMod from '../src/imageChecks.js';
import defaults from '../src/defaults.js';

const { verdictOf } = verdictMod;
const { inspect, sizeResult, paletteResult } = imageMod;
const feed = defaults.DEFAULT_FORMATS[0];
const r = (outcome, required = true) => ({ outcome, required });
const png = (width, height, background = '#ff0000') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();

describe('verdict', () => {
  it('is non-aligned only when a required rule fails', () => {
    expect(verdictOf([r('passed'), r('fail')])).toBe('non_aligned');
    expect(verdictOf([r('fail', false)])).toBe('partial');
  });
  it('is partial on a warning or when the AI cannot tell', () => {
    expect(verdictOf([r('warning')])).toBe('partial');
    expect(verdictOf([r('passed'), r('cant_tell')])).toBe('aligned');
    // A rule the AI skipped was never looked at, so it still holds the result back.
    expect(verdictOf([{ ...r('cant_tell'), unanswered: true }])).toBe('partial');
  });
  it('is aligned when everything passes or does not apply', () => {
    expect(verdictOf([r('passed'), r('not_applicable')])).toBe('aligned');
  });
});

describe('code checks', () => {
  it('judges size by the format', () => {
    expect(sizeResult(feed, 1080, 1350).outcome).toBe('passed');
    expect(sizeResult(feed, 2160, 2700).outcome).toBe('warning');
    expect(sizeResult(feed, 540, 675).outcome).toBe('fail');
    expect(sizeResult(feed, 1200, 630).outcome).toBe('fail');
  });
  it('reads real images and refuses other files', async () => {
    expect(await inspect(await png(20, 30))).toEqual({ mime: 'image/png', width: 20, height: 30 });
    await expect(inspect(Buffer.from('%PDF-1.4 not an image'))).rejects.toMatchObject({ status: 422 });
    const gif = await sharp(await png(5, 5)).gif().toBuffer();
    await expect(inspect(gif)).rejects.toMatchObject({ status: 422 });
  });
  it('compares colours with the palette as a warning, never a fail', async () => {
    const colors = [{ name: 'Red', hex: '#FF0000' }];
    expect((await paletteResult(await png(20, 20), colors)).outcome).toBe('passed');
    const off = await paletteResult(await png(20, 20, '#00ff00'), colors);
    expect(off).toMatchObject({ outcome: 'warning', required: false });
    expect(await paletteResult(await png(5, 5), [])).toBeNull();
  });
});
