import { t } from '@af/shared';
import { AppError } from '../util/errors.ts';

export const MAX_ICON_BYTES = 262_144;
export type IconExt = 'png' | 'jpg' | 'svg';
export const ICON_TYPES: Record<IconExt, string> = { png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml' };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPG = [0xff, 0xd8, 0xff];
const starts = (b: Buffer, sig: number[]) => sig.every((v, i) => b[i] === v);

/** Best-effort decode; an out-of-range code point (e.g. a huge `&#99999999;`) becomes empty
 *  rather than throwing, so a malformed reference never turns a 400 into a 500. */
const toChar = (codePoint: number): string => { try { return String.fromCodePoint(codePoint); } catch { return ''; } };

/** Decodes numeric character references (`&#NN;`, `&#xHH;`) so an evasion like
 *  `javascript&#58;...` or `java&#115;cript:` is caught by the same checks as literal text. */
const decodeNumericEntities = (s: string): string =>
  s
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => toChar(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, dec: string) => toChar(parseInt(dec, 10)));

/** Spec map-v1 §5.1: PNG/JPG/SVG ≤ 256 KB, magic bytes checked, unsafe SVG refused (never sanitised). */
export function validateIcon(mediaType: string, bytes: Buffer): IconExt {
  if (bytes.length > MAX_ICON_BYTES) throw new AppError(413, t('error.iconTooLarge'));
  if (mediaType === 'image/png' && starts(bytes, PNG)) return 'png';
  if (mediaType === 'image/jpeg' && starts(bytes, JPG)) return 'jpg';
  if (mediaType === 'image/svg+xml') {
    const raw = bytes.toString('utf8');
    if (!/^\s*(?:﻿)?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(raw)) throw new AppError(400, t('error.notSvg'));
    const text = decodeNumericEntities(raw);
    // A javascript: URI can be split by literal whitespace/control chars inside the word
    // itself (e.g. "java\tscript:"); strip those before testing this one pattern only — the
    // other checks below need whitespace/quote/slash boundaries to stay intact (e.g. the
    // on-attribute check), so they run against `text` unstripped.
    const noInnerGaps = text.replace(/[\s\x00-\x1f]+/g, '');
    const unsafe =
      /<script/i.test(text) ||
      /[\s/"']on[a-z]+\s*=/i.test(text) ||
      /javascript\s*:/i.test(noInnerGaps) ||
      /<foreignObject/i.test(text);
    if (unsafe) throw new AppError(400, t('error.svgScript'));
    return 'svg';
  }
  throw new AppError(400, t('error.iconType'));
}
