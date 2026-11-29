import { describe, it, expect } from 'vitest';
import { validateIcon, MAX_ICON_BYTES } from '../../src/hub/icon.ts';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const svg = (s: string) => Buffer.from(s, 'utf8');
const status = (f: () => unknown) => { try { f(); return 0; } catch (e: any) { return e.status; } };

describe('validateIcon', () => {
  it('accepts real PNG, JPG and a plain SVG', () => {
    expect(validateIcon('image/png', png)).toBe('png');
    expect(validateIcon('image/jpeg', jpg)).toBe('jpg');
    expect(validateIcon('image/svg+xml', svg('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>'))).toBe('svg');
  });
  it('accepts a normal SVG with a numeric-entity in text content and ordinary attributes', () => {
    const ok = svg('<svg xmlns="http://www.w3.org/2000/svg"><text font-family="Montserrat" data-role="x">&#169; 2026</text></svg>');
    expect(validateIcon('image/svg+xml', ok)).toBe('svg');
  });
  it('rejects unsafe or oversized icons', () => {
    expect(status(() => validateIcon('image/png', jpg))).toBe(400);                                   // wrong magic bytes
    expect(status(() => validateIcon('image/gif', png))).toBe(400);                                   // type not allowed
    expect(status(() => validateIcon('image/svg+xml', svg('<svg><script>alert(1)</script></svg>')))).toBe(400);
    expect(status(() => validateIcon('image/svg+xml', svg('<svg onload="x()"></svg>')))).toBe(400);
    expect(status(() => validateIcon('image/svg+xml', svg('<svg><a href="javascript:x()"/></svg>')))).toBe(400);
    expect(status(() => validateIcon('image/svg+xml', svg('<html>not svg</html>')))).toBe(400);
    expect(status(() => validateIcon('image/png', Buffer.concat([png, Buffer.alloc(MAX_ICON_BYTES)])))).toBe(413);
    // Bypass attempts: slash before the event attribute, and numeric character references
    // (decimal / hex / mixed-in-word) hiding "javascript:" from a literal-text scan.
    expect(status(() => validateIcon('image/svg+xml', svg('<svg/onload="x()"></svg>')))).toBe(400);
    expect(status(() => validateIcon('image/svg+xml', svg('<svg><a href="javascript&#58;x()"/></svg>')))).toBe(400);
    expect(status(() => validateIcon('image/svg+xml', svg('<svg><a href="javascript&#x3A;x()"/></svg>')))).toBe(400);
    expect(status(() => validateIcon('image/svg+xml', svg('<svg><a href="java&#115;cript:x()"/></svg>')))).toBe(400);
    expect(status(() => validateIcon('image/svg+xml', svg('<svg><foreignObject><div/></foreignObject></svg>')))).toBe(400);
  });
});
