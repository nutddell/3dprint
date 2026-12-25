/**
 * Cute emoji that can be mixed into a name. They are drawn from Noto Emoji (monochrome outline
 * font, SIL OFL 1.1), cut to a Bold instance and subset to exactly this list, so keep the font
 * (public/fonts/NotoEmoji-Bold.ttf) in step when changing it: scripts/subset-emoji.sh.
 */
export const EMOJI_GROUPS: { label: string; items: string[] }[] = [
  { label: 'หัวใจ & ดาว', items: ['❤', '💖', '💕', '💗', '💘', '💝', '⭐', '🌟', '✨', '💫', '🌈', '💎', '👑', '🎀'] },
  { label: 'หน้ายิ้ม', items: ['😊', '😍', '🥰', '😘', '😎', '🤩', '😆', '😋', '😇', '🥳', '😺', '😻'] },
  { label: 'สัตว์', items: ['🐱', '🐶', '🐰', '🐻', '🐼', '🐨', '🐷', '🐸', '🐥', '🐧', '🦄', '🐳', '🦋', '🐝', '🐞', '🐾'] },
  { label: 'ดอกไม้ & ธรรมชาติ', items: ['🌸', '🌺', '🌻', '🌷', '🌹', '🍀', '🌵', '🌙', '☀', '☁', '❄', '⚡', '🔥'] },
  { label: 'ขนม & ผลไม้', items: ['🍓', '🍒', '🍑', '🍉', '🍌', '🍎', '🍩', '🍰', '🧁', '🍭', '🍦', '☕', '🍕', '🍔'] },
  { label: 'อื่นๆ', items: ['🎈', '🎁', '🎵', '🎶', '⚽', '🏀', '🎮', '🚗', '✈', '🚀', '📷', '💌'] },
]

export const EMOJIS = EMOJI_GROUPS.flatMap((g) => g.items)

const PICTO = /\p{Extended_Pictographic}/u

/** True for an emoji character (pictographic code point). */
export const isEmoji = (ch: string) => PICTO.test(ch)

/** Drop the invisible parts of emoji sequences (variation selectors, joiners, skin tones). */
export const cleanEmoji = (text: string) => text.replace(/[\uFE0E\uFE0F\u200D]|\uD83C[\uDFFB-\uDFFF]/g, '')
