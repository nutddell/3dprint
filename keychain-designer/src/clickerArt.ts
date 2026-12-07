import type { ClickerArtMode } from './geometry'

/**
 * Ready-made pictures for the clicker v3 lid, drawn for this app (no outside artwork).
 * Solid shapes ('outline') are turned into lines by the builder; 'asis' ones are line drawings.
 * White fills cut holes (windows, eyes) that then get their own outline.
 */
export interface ArtPreset {
  id: string
  name: string
  mode: ClickerArtMode
  svg: string
}

const svg = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w * 2}" height="${h * 2}" viewBox="0 0 ${w} ${h}">${body}</svg>`

const WHEELS = (a: number, b: number, y: number) =>
  `<circle cx="${a}" cy="${y}" r="36" fill="#fff"/><circle cx="${b}" cy="${y}" r="36" fill="#fff"/>` +
  `<circle cx="${a}" cy="${y}" r="29"/><circle cx="${b}" cy="${y}" r="29"/>` +
  `<circle cx="${a}" cy="${y}" r="11" fill="#fff"/><circle cx="${b}" cy="${y}" r="11" fill="#fff"/>`

export const ART_PRESETS: ArtPreset[] = [
  {
    id: 'car',
    name: 'รถเก๋ง',
    mode: 'outline',
    svg: svg(
      420,
      175,
      `<path d="M20,135 L20,105 Q24,84 60,78 L120,72 Q152,34 200,30 L268,30 Q312,33 342,72 L372,78 Q398,84 398,106 L398,135 Z"/>` +
        `<path fill="#fff" d="M136,70 Q162,44 200,41 L226,41 L226,70 Z M238,41 L264,41 Q296,44 322,70 L238,70 Z"/>` +
        WHEELS(98, 318, 135),
    ),
  },
  {
    id: 'pickup',
    name: 'รถกระบะ',
    mode: 'outline',
    svg: svg(
      420,
      175,
      `<path d="M15,135 V82 H190 V45 Q192,36 204,36 H262 Q274,36 282,46 L312,80 L382,88 Q400,92 400,110 V135 Z"/>` +
        `<path fill="#fff" d="M206,48 H258 Q266,48 271,55 L292,80 H206 Z"/>` +
        WHEELS(92, 322, 135),
    ),
  },
  {
    id: 'moto',
    name: 'มอเตอร์ไซค์',
    mode: 'outline',
    svg: svg(
      320,
      190,
      `<circle cx="65" cy="135" r="45"/><circle cx="255" cy="135" r="45"/>` +
        `<circle cx="65" cy="135" r="28" fill="#fff"/><circle cx="255" cy="135" r="28" fill="#fff"/>` +
        `<path d="M60,128 L118,78 L150,70 L178,92 L212,92 L232,58 L214,48 L222,30 L252,46 L240,74 L262,128 L246,136 L222,100 L196,128 Z"/>` +
        `<path d="M112,82 Q120,58 150,56 L196,60 Q204,66 198,76 L152,80 Z"/>`,
    ),
  },
  {
    id: 'bike',
    name: 'จักรยาน',
    mode: 'asis',
    svg: svg(
      300,
      180,
      `<g fill="none" stroke="#000" stroke-width="11" stroke-linecap="round" stroke-linejoin="round">` +
        `<circle cx="70" cy="120" r="44"/><circle cx="230" cy="120" r="44"/>` +
        `<path d="M70,120 L118,58 H200 L230,120 M118,58 L148,120 L200,58 M148,120 H70"/>` +
        `<path d="M102,40 H138 M118,40 V58 M200,58 L192,32 H218"/></g>`,
    ),
  },
  {
    id: 'heart',
    name: 'หัวใจ',
    mode: 'outline',
    svg: svg(
      200,
      180,
      `<path d="M100,170 C40,122 10,92 10,56 C10,26 34,8 60,8 C80,8 92,20 100,32 C108,20 120,8 140,8 C166,8 190,26 190,56 C190,92 160,122 100,170 Z"/>`,
    ),
  },
  {
    id: 'star',
    name: 'ดาว',
    mode: 'outline',
    svg: svg(200, 190, `<polygon points="100,6 124,72 194,72 138,114 160,182 100,140 40,182 62,114 6,72 76,72" stroke="#000" stroke-width="6" stroke-linejoin="round"/>`),
  },
  {
    id: 'crown',
    name: 'มงกุฎ',
    mode: 'outline',
    svg: svg(
      220,
      170,
      `<path d="M28,128 L14,40 L66,88 L110,22 L154,88 L206,40 L192,128 Z"/><rect x="28" y="138" width="164" height="22" rx="6"/>` +
        `<circle cx="14" cy="34" r="12"/><circle cx="110" cy="16" r="12"/><circle cx="206" cy="34" r="12"/>`,
    ),
  },
  {
    id: 'bolt',
    name: 'สายฟ้า',
    mode: 'outline',
    svg: svg(160, 200, `<polygon points="104,4 22,114 76,114 52,196 140,78 86,78 118,4"/>`),
  },
  {
    id: 'cat',
    name: 'แมว',
    mode: 'outline',
    svg: svg(
      200,
      160,
      `<path d="M30,62 L38,8 L82,40 Q100,35 118,40 L162,8 L170,62 Q186,92 170,122 Q150,152 100,152 Q50,152 30,122 Q14,92 30,62 Z"/>` +
        `<ellipse cx="70" cy="90" rx="11" ry="15" fill="#fff"/><ellipse cx="130" cy="90" rx="11" ry="15" fill="#fff"/>` +
        `<path fill="#fff" d="M88,114 H112 L100,128 Z"/>`,
    ),
  },
  {
    id: 'dog',
    name: 'หมา',
    mode: 'outline',
    svg: svg(
      220,
      170,
      `<ellipse cx="44" cy="74" rx="24" ry="48" transform="rotate(22 44 74)"/><ellipse cx="176" cy="74" rx="24" ry="48" transform="rotate(-22 176 74)"/>` +
        `<path d="M70,34 Q110,10 150,34 Q172,70 162,112 Q150,160 110,162 Q70,160 58,112 Q48,70 70,34 Z"/>` +
        `<ellipse cx="88" cy="84" rx="10" ry="13" fill="#fff"/><ellipse cx="132" cy="84" rx="10" ry="13" fill="#fff"/>` +
        `<ellipse cx="110" cy="122" rx="17" ry="12" fill="#fff"/>`,
    ),
  },
  {
    id: 'paw',
    name: 'อุ้งเท้า',
    mode: 'outline',
    svg: svg(
      200,
      190,
      `<path d="M100,92 C138,92 166,130 160,158 C155,180 130,176 100,170 C70,176 45,180 40,158 C34,130 62,92 100,92 Z"/>` +
        `<ellipse cx="32" cy="88" rx="20" ry="26" transform="rotate(-20 32 88)"/><ellipse cx="72" cy="40" rx="21" ry="28" transform="rotate(-8 72 40)"/>` +
        `<ellipse cx="128" cy="40" rx="21" ry="28" transform="rotate(8 128 40)"/><ellipse cx="168" cy="88" rx="20" ry="26" transform="rotate(20 168 88)"/>`,
    ),
  },
  {
    id: 'gamepad',
    name: 'จอยเกม',
    mode: 'outline',
    svg: svg(
      240,
      150,
      `<path d="M62,20 H178 Q222,20 230,80 Q238,140 200,140 Q178,140 160,110 H80 Q62,140 40,140 Q2,140 10,80 Q18,20 62,20 Z"/>` +
        `<path fill="#fff" d="M56,58 H72 V74 H88 V90 H72 V106 H56 V90 H40 V74 H56 Z"/>` +
        `<circle cx="172" cy="66" r="10" fill="#fff"/><circle cx="194" cy="88" r="10" fill="#fff"/>`,
    ),
  },
  {
    id: 'music',
    name: 'โน้ตดนตรี',
    mode: 'outline',
    svg: svg(
      200,
      190,
      `<ellipse cx="50" cy="150" rx="34" ry="25" transform="rotate(-20 50 150)"/><ellipse cx="160" cy="126" rx="34" ry="25" transform="rotate(-20 160 126)"/>` +
        `<rect x="70" y="30" width="14" height="122"/><rect x="180" y="8" width="14" height="122"/>` +
        `<polygon points="70,30 194,8 194,40 70,62"/>`,
    ),
  },
  {
    id: 'coffee',
    name: 'แก้วกาแฟ',
    mode: 'outline',
    svg: svg(
      220,
      190,
      `<circle cx="160" cy="100" r="34"/><circle cx="160" cy="100" r="18" fill="#fff"/>` +
        `<path d="M24,50 H164 V122 Q164,166 120,166 H68 Q24,166 24,122 Z"/>` +
        `<ellipse cx="94" cy="178" rx="88" ry="10"/>` +
        `<path d="M66,40 Q54,26 66,14 Q78,2 66,-10 M100,40 Q88,26 100,14 Q112,2 100,-10" fill="none" stroke="#000" stroke-width="9" stroke-linecap="round" transform="translate(0 6)"/>`,
    ),
  },
]

export const artPresetUrl = (p: ArtPreset) => `data:image/svg+xml;utf8,${encodeURIComponent(p.svg)}`

export function artPresetFile(p: ArtPreset): File {
  return new File([p.svg], `${p.id}.svg`, { type: 'image/svg+xml' })
}
