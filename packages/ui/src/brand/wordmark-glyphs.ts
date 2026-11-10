/**
 * Vector masters for the PROP VENTURAS wordmark, copied verbatim from the brand kit
 * (design/brand/svg/prop-venturas-wordmark-*.svg). Do not redraw, stretch or re-space.
 * The cut and compact masters differ only in the R leg.
 */
export const WORDMARK_VIEW_BOX = "-6 -7.5 1030 115";
export const WORDMARK_ASPECT = 1030 / 115;
/** Horizon cut band of the wordmark master: y=60..64 in glyph units. */
export const WORDMARK_CUT = { x: -6, y: 60, width: 1030, height: 4 } as const;

const P = "M0 0H40A30 30 0 0 1 40 60H22V100H0Z M22 18V42H40A9 12 0 0 0 40 18Z";
const R_CUT = `${P} M30.36 60H52.36L76 100H54Z`;
const R_COMPACT = `${P} M24.45 50H46.45L76 100H54Z`;

interface WordmarkGlyph {
  readonly x: number;
  readonly d: string;
  readonly compactD?: string;
}

export const WORDMARK_GLYPHS: readonly WordmarkGlyph[] = [
  { x: 0, d: P },
  { x: 80, d: R_CUT, compactD: R_COMPACT },
  {
    x: 150,
    d: "M0 50A50 51.5 0 0 1 100 50A50 51.5 0 0 1 0 50Z M21 50A29 33 0 0 0 79 50A29 33 0 0 0 21 50Z",
  },
  { x: 260, d: P },
  { x: 364, d: "M0 0H24L46 59.5L68 0H92L55 100H37Z" },
  { x: 462, d: "M0 0H62V18H22V42H56V60H22V82H64V100H0Z" },
  { x: 540, d: "M0 0H24L62 64V0H84V100H60L22 36V100H0Z" },
  { x: 604, d: "M-2 0H92V18H66V100H44V18H-2Z" },
  { x: 704, d: "M0 0H22V60A18 22 0 0 0 58 60V0H80V60A40 41.5 0 0 1 0 60Z" },
  { x: 800, d: R_CUT, compactD: R_COMPACT },
  { x: 860, d: "M37 0H55L92 100H68L46 40.5L24 100H0Z" },
];

/** The final S is a stroked path in the master (stroke-width 21), rendered with the glyph colour. */
export const WORDMARK_S = {
  x: 948,
  d: "M60 24C56 13 46 10 34 10C20 10 11.5 17 11.5 28C11.5 40 22 44 33 47.5C47 52 56.5 57 56.5 71.5C56.5 84 46 90 33 90C19 90 10 84 6 73",
  strokeWidth: 21,
} as const;

/** Monogram master geometry (viewBox "-4 -3 93 106"), horizon cut at y=70..74. */
export const MONOGRAM_VIEW_BOX = "-4 -3 93 106";
export const MONOGRAM_ASPECT = 93 / 106;
export const MONOGRAM_PATH = "M0 0H50A35 35 0 0 1 50 70H24V100H0Z M24 18L40.5 47L57 18Z";
export const MONOGRAM_CUT = { x: -10, y: 70, width: 120, height: 4 } as const;
