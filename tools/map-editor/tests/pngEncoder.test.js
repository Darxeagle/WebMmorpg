import { describe, it, expect } from 'vitest';
import zlib from 'zlib';
import { encodePng } from '../src/render/pngEncoder.js';

describe('encodePng', () => {
  it('writes a valid PNG signature, IHDR with the right dimensions, and a zlib-decodable IDAT', () => {
    const width = 3, height = 2;
    // row0: red, green, blue; row1: white, black, white
    const rgb = Buffer.from([
      255, 0, 0, 0, 255, 0, 0, 0, 255,
      255, 255, 255, 0, 0, 0, 255, 255, 255,
    ]);

    const png = encodePng(width, height, rgb);

    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const ihdrLen = png.readUInt32BE(8);
    expect(ihdrLen).toBe(13);
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
    const ihdr = png.subarray(16, 16 + 13);
    expect(ihdr.readUInt32BE(0)).toBe(width);
    expect(ihdr.readUInt32BE(4)).toBe(height);
    expect(ihdr[8]).toBe(8); // bit depth
    expect(ihdr[9]).toBe(2); // color type: truecolor

    const idatLenOffset = 16 + 13 + 4; // past IHDR data + its CRC
    const idatLen = png.readUInt32BE(idatLenOffset);
    const idatStart = idatLenOffset + 4 + 4; // length + type
    const idat = png.subarray(idatStart, idatStart + idatLen);
    const raw = zlib.inflateSync(idat);

    // Each scanline is a leading filter-type byte (0) + width*3 raw RGB bytes.
    expect(raw.length).toBe((width * 3 + 1) * height);
    expect(raw[0]).toBe(0); // row0 filter byte
    expect(raw.subarray(1, 1 + width * 3)).toEqual(rgb.subarray(0, width * 3));
    expect(raw[1 + width * 3]).toBe(0); // row1 filter byte
    expect(raw.subarray(2 + width * 3, 2 + width * 6)).toEqual(rgb.subarray(width * 3, width * 6));
  });
});
