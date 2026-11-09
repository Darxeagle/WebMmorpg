import { describe, it, expect } from 'vitest';
import { HEX_COLOR, isHexColor, normalizeColor, parseColor, toHex, mixColors, rgbToOklab, oklabToRgb, deltaE, rampPalette, shiftLightness } from '../lib/kernel/color.js';

describe('authored colour grammar', () => {
  it('HEX_COLOR accepts #rgb, #rrggbb and #rrggbbaa in any case; nothing else', () => {
    for (const ok of ['#fff', '#FFF', '#6f8a45', '#6F8A45', '#6f8a4580']) expect(isHexColor(ok), ok).toBe(true);
    for (const bad of ['', '#12', '#1234', '#12345', '#1234567', '6f8a45', '#gg0000', 'green', 'rgb(1,2,3)', ' #fff', 42, null, undefined]) expect(isHexColor(bad), String(bad)).toBe(false);
    expect(HEX_COLOR.source).toBe('^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$'); // the string the op schemas use as `pattern`
  });
});

describe('normalizeColor: the one spelling used to group and compare colours', () => {
  it('trims, lower-cases and expands #rgb; leaves everything else alone', () => {
    expect(normalizeColor('#FFF')).toBe('#ffffff');
    expect(normalizeColor(' #5A463A ')).toBe('#5a463a');
    expect(normalizeColor('#fff')).toBe(normalizeColor('#ffffff'));
    expect(normalizeColor('#aabbcc80')).toBe('#aabbcc80'); // alpha is kept: it is data the client may honour
    expect(normalizeColor('Green')).toBe('green');
    expect(normalizeColor('')).toBe('');
    for (const nonString of [null, undefined, 5, {}]) expect(normalizeColor(nonString)).toBe('');
  });
});

describe('colour helpers (preview)', () => {
  it('parses #rgb, #rrggbb, #rrggbbaa, rgb()/rgba() and names; rejects junk', () => {
    expect(parseColor('#fff')).toEqual([255, 255, 255]);
    expect(parseColor('#29A337')).toEqual([41, 163, 55]);
    expect(parseColor('#29a33780')).toEqual([41, 163, 55]);
    expect(parseColor('rgb(10, 20, 30)')).toEqual([10, 20, 30]);
    expect(parseColor('rgba(10,20,30,0.5)')).toEqual([10, 20, 30]);
    expect(parseColor('rgb(100%, 0%, 50%)')).toEqual([255, 0, 128]);
    expect(parseColor('LightGray')).toEqual([211, 211, 211]);
    expect(parseColor([300, -5, 7.4])).toEqual([255, 0, 7]);
    for (const bad of ['', '#12', '#gg0000', 'notacolour', 'rgb(1,2)', 42, null, undefined]) expect(parseColor(bad), String(bad)).toBeNull();
  });

  it('toHex and mixColors', () => {
    expect(toHex([41, 163, 55])).toBe('#29a337');
    expect(mixColors([0, 0, 0], [100, 200, 50], 0.5)).toEqual([50, 100, 25]);
  });
});

describe('OKLab helpers (paint gradients)', () => {
  it('rgb -> oklab -> rgb round-trips every colour of a coarse grid to the same bytes', () => {
    for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) expect(oklabToRgb(rgbToOklab([r, g, b])), `${r},${g},${b}`).toEqual([r, g, b]);
  });

  it('knows the anchors: white is L 1, black is L 0, grey has no chroma', () => {
    const [lw, aw, bw] = rgbToOklab([255, 255, 255]);
    expect(lw).toBeCloseTo(1, 3);
    expect(Math.abs(aw) + Math.abs(bw)).toBeLessThan(0.001);
    expect(rgbToOklab([0, 0, 0])[0]).toBeCloseTo(0, 6);
    const [, ag, bg] = rgbToOklab([128, 128, 128]);
    expect(Math.abs(ag) + Math.abs(bg)).toBeLessThan(0.001);
  });

  it('deltaE is 100 x the OKLab distance: zero for the same colour, symmetric, accepts hex and rgb', () => {
    expect(deltaE('#6f8a45', '#6f8a45')).toBe(0);
    expect(deltaE('#000000', '#ffffff')).toBeCloseTo(100, 0);
    expect(deltaE('#3a4a28', '#141a0e')).toBeCloseTo(deltaE('#141a0e', '#3a4a28'), 10);
    expect(deltaE([58, 74, 40], '#3a4a28')).toBe(0);
    // the spike's reference values: a rim palette #3a4a28 -> #141a0e over 5 steps has a largest step of about 4.6
    const rim = rampPalette(['#3a4a28', '#141a0e'], 5);
    const steps = rim.slice(1).map((c, i) => deltaE(rim[i], c));
    expect(Math.max(...steps)).toBeGreaterThan(4);
    expect(Math.max(...steps)).toBeLessThan(5.2);
    expect(() => deltaE('nope', '#fff')).toThrow(/not a colour/);
  });

  it('rampPalette of two anchors: both ends included, n colours, evenly spaced steps, n = 1 is the start', () => {
    const ramp = rampPalette(['#3a4a28', '#141a0e'], 6);
    expect(ramp).toHaveLength(6);
    expect(ramp[0]).toBe('#3a4a28');
    expect(ramp.at(-1)).toBe('#141a0e');
    expect(rampPalette(['#ff0000', '#0000ff'], 1)).toEqual(['#ff0000']);
    const steps = ramp.slice(1).map((c, i) => deltaE(ramp[i], c));
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.6); // even in OKLab (hex rounding of dark tones is what is left)
    for (const c of ramp) expect(HEX_COLOR.test(c)).toBe(true);
    expect(rampPalette(['#000', '#fff'], 5)).toEqual(rampPalette([[0, 0, 0], [255, 255, 255]], 5));
  });

  it('shiftLightness shifts only the OKLab lightness: lighter is lighter, darker is darker, by about the asked deltaE, the hue stays', () => {
    const base = '#364529';
    const light = shiftLightness(base, 0.05);
    const dark = shiftLightness(base, -0.05);
    const L = (c) => rgbToOklab(parseColor(c));
    expect(L(light)[0]).toBeGreaterThan(L(base)[0]);
    expect(L(dark)[0]).toBeLessThan(L(base)[0]);
    expect(deltaE(base, light)).toBeGreaterThan(4);
    expect(deltaE(base, light)).toBeLessThan(6.5);
    expect(deltaE(base, dark)).toBeGreaterThan(4);
    expect(deltaE(base, dark)).toBeLessThan(6.5);
    expect(shiftLightness(base, 0)).toBe(base);
    expect(shiftLightness('#000000', -0.2)).toMatch(/^#[0-9a-f]{6}$/); // clamped into 0.02..0.98
    expect(shiftLightness('#ffffff', 0.2)).toMatch(/^#[0-9a-f]{6}$/);
    expect(shiftLightness('#ffffff', 0.2)).not.toBe('#ffffff');
    expect(shiftLightness([54, 69, 41], 0.05)).toBe(light); // [r,g,b] works too
    expect(() => shiftLightness('nope', 0.1)).toThrow(/not a colour/);
  });

  it('rampPalette goes through any number of anchors (first and last included), and one anchor is a flat tone', () => {
    const p = rampPalette(['#202020', '#808080', '#e0e0e0'], 5);
    expect(p).toHaveLength(5);
    expect(p[0]).toBe('#202020');
    expect(p.at(-1)).toBe('#e0e0e0');
    expect(deltaE(rampPalette(['#202020', '#808080', '#e0e0e0'], 3)[1], '#808080')).toBeLessThan(8); // the samples are evenly spaced along the path, not pinned to the anchors
    expect(rampPalette(['#3a4a28'], 4)).toEqual(['#3a4a28', '#3a4a28', '#3a4a28', '#3a4a28']);
    expect(rampPalette(['#112233', '#112233'], 3)).toEqual(['#112233', '#112233', '#112233']); // a zero-length path does not divide by zero
    expect(() => rampPalette([], 3)).toThrow(/at least one anchor/);
    const steps = p.slice(1).map((c, i) => deltaE(p[i], c));
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(1.5);
  });
});
