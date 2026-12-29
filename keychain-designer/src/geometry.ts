import * as hb from 'harfbuzzjs'
import { cleanEmoji, isEmoji } from './emojis'
import ClipperLib from 'clipper-lib'
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { FONTS, THAI_FALLBACK_ID, fontUrl, type FontOption } from './fonts'

import { CLIPPER_SCALE as S, type Path } from './units'

export const PLATE_THICKNESS = 3 // mm
export const TEXT_THICKNESS = 2 // mm, raised above the plate
export const PLATE_MARGIN = 4 // mm around the letters
const RING_WALL = 2.5 // mm of plastic around the hole
const RING_GAP = 1.2 // mm between the hole and the plate edge

export type RingSide = 'left' | 'right' | 'top' | 'bottom'
export interface RingOptions {
  side: RingSide
  /** Hole diameter in mm. */
  holeDiameter: number
}
export const DEFAULT_RING: RingOptions = { side: 'left', holeDiameter: 5 }


interface LoadedFont {
  font: hb.Font
  /** Height of the capital "H" in font units: the reference for "letter height". */
  capHeight: number
  upem: number
}

const fontCache = new Map<string, Promise<LoadedFont>>()

export function loadFont(opt: FontOption): Promise<LoadedFont> {
  let p = fontCache.get(opt.id)
  if (!p) {
    p = fetch(fontUrl(opt))
      .then((r) => {
        if (!r.ok) throw new Error(`โหลดฟอนต์ ${opt.name} ไม่สำเร็จ`)
        return r.arrayBuffer()
      })
      .then((data) => {
        const face = new hb.Face(new hb.Blob(data))
        const font = new hb.Font(face)
        return { font, capHeight: measureCapHeight(font, face.upem), upem: face.upem }
      })
    p.catch(() => fontCache.delete(opt.id))
    fontCache.set(opt.id, p)
  }
  return p
}

function measureCapHeight(font: hb.Font, upem: number): number {
  const buf = new hb.Buffer()
  buf.addText('H')
  buf.guessSegmentProperties()
  hb.shape(font, buf)
  const gid = buf.getGlyphInfos()[0]?.codepoint
  const ext = gid !== undefined ? font.glyphExtents(gid) : undefined
  return ext && ext.yBearing > 0 ? ext.yBearing : upem * 0.7
}

const isThai = (ch: string) => {
  const cp = ch.codePointAt(0)!
  return cp >= 0x0e00 && cp <= 0x0e7f
}

type RunFont = 'main' | 'thai' | 'emoji'

/**
 * Split text into runs that use the same font: Thai falls back to Kanit for English-only fonts,
 * emoji always come from the emoji font.
 */
function splitRuns(text: string, needFallback: boolean): { text: string; font: RunFont }[] {
  const runs: { text: string; font: RunFont }[] = []
  for (const ch of Array.from(text)) {
    const last = runs[runs.length - 1]
    // Spaces stay with whatever run they are in so they do not break shaping (the emoji font's
    // space is very wide, so a space after an emoji uses the text font).
    const font: RunFont =
      ch === ' ' && last ? (last.font === 'emoji' ? 'main' : last.font) : isEmoji(ch) ? 'emoji' : needFallback && isThai(ch) ? 'thai' : 'main'
    if (last && last.font === font) last.text += ch
    else runs.push({ text: ch, font })
  }
  return runs
}

const EMOJI_FONT: FontOption = { id: 'notoemoji', name: 'Noto Emoji', file: 'NotoEmoji-Bold.ttf', script: 'latin', style: 'ดีไซน์' }
// Emoji come out about as tall as a capital letter (their box is ~0.95 em, cap height ~0.8 of it).
const EMOJI_SCALE = 0.78

/** The emoji font, with a cap height that makes an emoji a little taller than a capital letter. */
async function loadEmojiFont(): Promise<LoadedFont> {
  const lf = await loadFont(EMOJI_FONT)
  return { ...lf, capHeight: lf.upem * EMOJI_SCALE }
}

/** Turn one glyph outline (font units) into closed polylines in Clipper units. */
function glyphPaths(cmds: hb.SvgPathCommand[], ox: number, oy: number, k: number): Path[] {
  const paths: Path[] = []
  let cur: Path = []
  let x = 0
  let y = 0
  const put = (px: number, py: number) => {
    cur.push({ X: Math.round((ox + px * k) * S), Y: Math.round((oy + py * k) * S) })
  }
  const close = () => {
    if (cur.length > 2) paths.push(cur)
    cur = []
  }
  for (const { type, values: v } of cmds) {
    switch (type) {
      case 'M':
        close()
        ;[x, y] = v
        put(x, y)
        break
      case 'L':
        ;[x, y] = v
        put(x, y)
        break
      case 'Q': {
        const n = 8
        for (let i = 1; i <= n; i++) {
          const t = i / n
          const a = (1 - t) * (1 - t)
          const b = 2 * (1 - t) * t
          const c = t * t
          put(a * x + b * v[0] + c * v[2], a * y + b * v[1] + c * v[3])
        }
        ;[x, y] = [v[2], v[3]]
        break
      }
      case 'C': {
        const n = 10
        for (let i = 1; i <= n; i++) {
          const t = i / n
          const mt = 1 - t
          const a = mt * mt * mt
          const b = 3 * mt * mt * t
          const c = 3 * mt * t * t
          const d = t * t * t
          put(a * x + b * v[0] + c * v[2] + d * v[4], a * y + b * v[1] + c * v[3] + d * v[5])
        }
        ;[x, y] = [v[4], v[5]]
        break
      }
      case 'Z':
        close()
        break
    }
  }
  close()
  return paths
}

/**
 * Shape the text with HarfBuzz (correct Thai vowel/tone mark placement) and return the outlines
 * grouped per letter: each spacing glyph together with the zero-width marks that follow it.
 */
async function textClusters(text: string, fontOpt: FontOption, sizeMm: number, trackingMm = 0): Promise<Path[][]> {
  text = cleanEmoji(text)
  const primary = await loadFont(fontOpt)
  const needFallback = fontOpt.script === 'latin' && Array.from(text).some(isThai)
  const emoji = Array.from(text).some(isEmoji) ? await loadEmojiFont() : null
  // Chunky English fonts pair with the chunky Thai one; the rest with Kanit.
  const fallbackId = fontOpt.style === 'อ้วนกลม' ? 'mitr' : THAI_FALLBACK_ID
  const fallback = needFallback ? await loadFont(FONTS.find((f) => f.id === fallbackId)!) : null

  const clusters: Path[][] = []
  let pen = 0 // mm
  for (const run of splitRuns(text, needFallback)) {
    const lf = run.font === 'emoji' && emoji ? emoji : run.font === 'thai' && fallback ? fallback : primary
    const k = sizeMm / lf.capHeight // mm per font unit
    const buf = new hb.Buffer()
    buf.addText(run.text)
    buf.guessSegmentProperties()
    hb.shape(lf.font, buf)
    const infos = buf.getGlyphInfos()
    const positions = buf.getGlyphPositions()
    infos.forEach((info, i) => {
      const pos = positions[i]
      // A glyph that takes up space starts a new letter; zero-width glyphs (Thai vowel/tone marks,
      // the split-off tail of ฎ/ฏ in some fonts) stay with the letter before them.
      if (pos.xAdvance > 0 || clusters.length === 0) clusters.push([])
      const cmds = lf.font.glyphToJson(info.codepoint)
      clusters[clusters.length - 1].push(...glyphPaths(cmds, pen + pos.xOffset * k, pos.yOffset * k, k))
      // Extra spacing only between letters, never after zero-width Thai marks.
      pen += pos.xAdvance * k + (pos.xAdvance > 0 ? trackingMm : 0)
    })
  }
  return clusters.filter((c) => c.length > 0) // spaces have no outline
}

async function textOutlines(text: string, fontOpt: FontOption, sizeMm: number, trackingMm = 0): Promise<Path[]> {
  return (await textClusters(text, fontOpt, sizeMm, trackingMm)).flat()
}

function union(paths: Path[]): Path[] {
  const c = new ClipperLib.Clipper()
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true)
  const out: Path[] = []
  c.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero)
  return out
}

function circle(cx: number, cy: number, r: number, n = 64): Path {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2
    return { X: Math.round((cx + Math.cos(a) * r) * S), Y: Math.round((cy + Math.sin(a) * r) * S) }
  })
}

function rect(x0: number, y0: number, x1: number, y1: number): Path {
  return [
    { X: x0 * S, Y: y0 * S },
    { X: x1 * S, Y: y0 * S },
    { X: x1 * S, Y: y1 * S },
    { X: x0 * S, Y: y1 * S },
  ].map((p) => ({ X: Math.round(p.X), Y: Math.round(p.Y) }))
}

/**
 * Plate = letters grown by the margin (holes filled) + keyring loop on the chosen side, minus the hole.
 * `anchor` is where the loop lines up along that side: a y (mm) for left/right, an x (mm) for top/bottom.
 */
interface PlateStyle {
  /** mm the outline is grown by. */
  grow: number
  /** mm radius of a morphological closing first: joins letters/marks closer than twice this. */
  close: number
  /** Fill the inside of letters (a flat plate) or keep their holes. */
  fillHoles: boolean
  /** Only the loop and its bridge, no plate under the design. */
  ringOnly?: boolean
}
const FLAT_PLATE: PlateStyle = { grow: PLATE_MARGIN, close: 0, fillHoles: true }

function offset(paths: Path[], mm: number): Path[] {
  const off = new ClipperLib.ClipperOffset(2, 0.02 * S)
  off.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon)
  const out: Path[] = []
  off.Execute(out, mm * S)
  return out
}

function plateOutline(raised: Path[], ring: RingOptions, anchor: number, style: PlateStyle = FLAT_PLATE): ClipperLib.PolyTree {
  let base = raised
  if (style.close > 0) base = offset(offset(base, style.close), -style.close)
  if (style.grow > 0) base = offset(base, style.grow)
  const outers = style.fillHoles ? base.filter((p) => ClipperLib.Clipper.Orientation(p)) : base

  // Our Y axis points up, so Clipper's "top" is the lowest y and "bottom" the highest.
  const rb = ClipperLib.Clipper.GetBounds(raised)
  const pb = ClipperLib.Clipper.GetBounds(outers)
  const r = { minX: rb.left / S, maxX: rb.right / S, minY: rb.top / S, maxY: rb.bottom / S }
  const p = { minX: pb.left / S, maxX: pb.right / S, minY: pb.top / S, maxY: pb.bottom / S }

  const hole = ring.holeDiameter / 2
  const outer = hole + RING_WALL
  const reach = hole + RING_GAP // ring centre distance beyond the plate edge
  let cx = 0
  let cy = 0
  // The bridge joins the loop to the design. It starts a little way in and keeps reaching further
  // until it really overlaps the design: under a word with descenders (j, y, Thai tails) the
  // middle of the bottom edge can be far from the nearest letter.
  const bridgeTo = (depth: number): Path => {
    switch (ring.side) {
      case 'left':
        return rect(cx, cy - outer, r.minX + depth, cy + outer)
      case 'right':
        return rect(r.maxX - depth, cy - outer, cx, cy + outer)
      case 'top':
        return rect(cx - outer, r.maxY - depth, cx + outer, cy)
      case 'bottom':
        return rect(cx - outer, cy, cx + outer, r.minY + depth)
    }
  }
  switch (ring.side) {
    case 'left':
      cx = p.minX - reach
      cy = anchor
      break
    case 'right':
      cx = p.maxX + reach
      cy = anchor
      break
    case 'top':
      cx = anchor
      cy = p.maxY + reach
      break
    case 'bottom':
      cx = anchor
      cy = p.minY - reach
      break
  }
  const span = ring.side === 'left' || ring.side === 'right' ? r.maxX - r.minX : r.maxY - r.minY
  let bridge = bridgeTo(outer)
  for (let depth = outer + 0.5; depth <= span; depth += 0.5) {
    if (areaMm2(clip([bridge], raised, ClipperLib.ClipType.ctIntersection)) >= outer * 1.5) break
    bridge = bridgeTo(depth)
  }

  const c = new ClipperLib.Clipper()
  c.AddPaths([...(style.ringOnly ? [] : outers), circle(cx, cy, outer), bridge], ClipperLib.PolyType.ptSubject, true)
  c.AddPath(circle(cx, cy, hole), ClipperLib.PolyType.ptClip, true)
  c.StrictlySimple = true
  const tree = new ClipperLib.PolyTree()
  c.Execute(ClipperLib.ClipType.ctDifference, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero)
  return tree
}

function treeFromPaths(paths: Path[]): ClipperLib.PolyTree {
  const c = new ClipperLib.Clipper()
  // No outlines that touch themselves at a point: the triangulator would leave a gap in the mesh there.
  c.StrictlySimple = true
  // A microscopic closing merges edges that run exactly along each other (a stem lined up with an
  // outline edge), which would otherwise become T-junctions in the mesh. 2 µm is invisible in print.
  c.AddPaths(offset(offset(paths, 0.002), -0.002), ClipperLib.PolyType.ptSubject, true)
  const tree = new ClipperLib.PolyTree()
  c.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero)
  return tree
}

// Drop near-duplicate and collinear points first: they can make the triangulation leave tiny gaps.
const toV2 = (p: Path) => ClipperLib.Clipper.CleanPolygon(p, 5).map((q) => new THREE.Vector2(q.X / S, q.Y / S))

function treeToShapes(tree: ClipperLib.PolyNode): THREE.Shape[] {
  const shapes: THREE.Shape[] = []
  const visit = (node: ClipperLib.PolyNode) => {
    for (const outer of node.Childs()) {
      const shape = new THREE.Shape(toV2(outer.Contour()))
      for (const hole of outer.Childs()) {
        shape.holes.push(new THREE.Path(toV2(hole.Contour())))
        visit(hole) // islands inside a hole are new outers
      }
      shapes.push(shape)
    }
  }
  visit(tree)
  return shapes
}

export interface KeychainModel {
  plate: THREE.BufferGeometry
  /** The raised part in the second colour (letters or traced image). */
  text: THREE.BufferGeometry
  /** Overall size in mm. */
  width: number
  length: number
  height: number
  /** Separately coloured pieces of the top part (e.g. one per griptok line); `text` is all of them merged. */
  parts?: THREE.BufferGeometry[]
  /** Two-sided keychains: the back half, assembled under the front (for the preview) and as printed. */
  back?: {
    plate: THREE.BufferGeometry
    text: THREE.BufferGeometry
    printPlate: THREE.BufferGeometry
    printText: THREE.BufferGeometry
  }
}

export async function buildKeychain(
  text: string,
  fontOpt: FontOption,
  sizeMm: number,
  ring: RingOptions = DEFAULT_RING,
): Promise<KeychainModel | null> {
  const letters = union(await textOutlines(text, fontOpt, sizeMm))
  // On the left/right the loop sits halfway up the capitals so it looks centred on the word
  // (Thai marks above/below would otherwise pull it off-centre).
  const sideAnchor = ring.side === 'left' || ring.side === 'right' ? sizeMm / 2 : undefined
  return buildFromRaised(letters, ring, sideAnchor)
}

/**
 * Raised part (already a clean union, Clipper units) on a plate grown by the margin,
 * with a keyring loop. `anchor` overrides where the loop lines up along its side (mm);
 * by default it is centred on the design.
 */
export function buildFromRaised(raised: Path[], ring: RingOptions = DEFAULT_RING, anchor?: number): KeychainModel | null {
  if (raised.length === 0) return null
  if (anchor === undefined) {
    const b = ClipperLib.Clipper.GetBounds(raised)
    anchor = ring.side === 'left' || ring.side === 'right' ? (b.top + b.bottom) / 2 / S : (b.left + b.right) / 2 / S
  }

  const plateShapes = treeToShapes(plateOutline(raised, ring, anchor))
  const raisedShapes = treeToShapes(treeFromPaths(raised))

  const plate = new THREE.ExtrudeGeometry(plateShapes, { depth: PLATE_THICKNESS, bevelEnabled: false })
  const top = new THREE.ExtrudeGeometry(raisedShapes, { depth: TEXT_THICKNESS, bevelEnabled: false })
  top.translate(0, 0, PLATE_THICKNESS)
  return centred(plate, top, PLATE_THICKNESS + TEXT_THICKNESS)
}

/** Move both parts so the plate is centred on the origin (bottom stays at z = 0) and measure it. */
function centred(plate: THREE.BufferGeometry, top: THREE.BufferGeometry, height: number): KeychainModel {
  plate.computeBoundingBox()
  top.computeBoundingBox()
  const bb = plate.boundingBox!.clone().union(top.boundingBox!)
  const cx = (bb.min.x + bb.max.x) / 2
  const cy = (bb.min.y + bb.max.y) / 2
  plate.translate(-cx, -cy, 0)
  top.translate(-cx, -cy, 0)
  return { plate, text: top, width: bb.max.x - bb.min.x, length: bb.max.y - bb.min.y, height }
}

/** Dimensional keychains: the first letter is the tallest, the rest get mixed heights. */
export const DIM_FIRST = 8 // mm
export const DIM_LEVELS = [7, 6.5, 6, 5.5, 5] // mm the other letters pick from
const DIM_STEP_MIN = 1 // mm neighbours always differ by at least this, so each letter stands out
const DIM_RING_THICKNESS = 2 // mm: thin loop, well below the shortest letter

/**
 * Letter heights: tallest first, then a shuffled (not stepped) mix so the word looks layered.
 * Seeded by the text and `seed`, so the same name keeps its heights until the user re-rolls.
 */
export function dimHeights(text: string, count: number, seed = 0): number[] {
  let h = 2166136261 ^ seed
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619)
  const rand = () => {
    h = (h + 0x6d2b79f5) | 0
    let t = Math.imul(h ^ (h >>> 15), 1 | h)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    if (i === 0) {
      out.push(DIM_FIRST)
      continue
    }
    const prev = out[i - 1]
    const prev2 = i > 1 ? out[i - 2] : null
    let pool = DIM_LEVELS.filter((v) => Math.abs(v - prev) >= DIM_STEP_MIN && v !== prev2)
    if (!pool.length) pool = DIM_LEVELS.filter((v) => Math.abs(v - prev) >= DIM_STEP_MIN)
    out.push(pool[Math.floor(rand() * pool.length)])
  }
  return out
}

function shift(paths: Path[], dxMm: number): Path[] {
  const d = Math.round(dxMm * S)
  return paths.map((p) => p.map((q) => ({ X: q.X + d, Y: q.Y })))
}

function clip(a: Path[], b: Path[], type: number): Path[] {
  const c = new ClipperLib.Clipper()
  c.AddPaths(a, ClipperLib.PolyType.ptSubject, true)
  c.AddPaths(b, ClipperLib.PolyType.ptClip, true)
  const out: Path[] = []
  c.Execute(type, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero)
  return out
}

/** Net area in mm² (holes subtract). */
const areaMm2 = (paths: Path[]) => paths.reduce((sum, p) => sum + ClipperLib.Clipper.Area(p), 0) / (S * S)

/**
 * Join pieces of one letter that float apart (Thai vowels/tone marks above or below, the dot of i/j)
 * with a short vertical stem, so nothing falls off when there is no base plate.
 */
function joinLetterPieces(letter: Path[], sizeMm: number): Path[] {
  let shape = union(letter)
  const stem = Math.max(1.6, sizeMm * 0.1)
  for (let guard = 0; guard < 6; guard++) {
    const tree = treeFromPaths(shape)
    const pieces = tree.Childs()
    if (pieces.length < 2) break
    // Keep the biggest piece, connect the next one to it.
    const sized = pieces
      .map((n) => ({ n, area: Math.abs(ClipperLib.Clipper.Area(n.Contour())) }))
      .sort((x, y) => y.area - x.area)
    const main = sized[0].n
    const loose = sized[1].n
    const mb = ClipperLib.Clipper.GetBounds([main.Contour()])
    const lb = ClipperLib.Clipper.GetBounds([loose.Contour()])
    const others = union(sized.filter((p) => p.n !== loose).map((p) => p.n.Contour()))
    const dx = (mb.left + mb.right - lb.left - lb.right) / 2 / S
    const dy = (mb.top + mb.bottom - lb.top - lb.bottom) / 2 / S
    // Grow a stem from the loose piece towards the rest of the letter until it really bites into it:
    // up/down for marks above/below, sideways for pieces beside it (e.g. the two halves of แ).
    const lx = (lb.left + lb.right) / 2 / S
    const ly = (lb.top + lb.bottom) / 2 / S
    const loosePaths = [loose.Contour()]
    const need = stem * 0.8 // mm² the stem must share with the letter
    // A thin mark cannot share that much with a stem; a quarter of its own area is enough to hold it.
    const needLoose = Math.min(need, 0.25 * Math.abs(areaMm2(loosePaths)))
    const bites = (bar: Path) =>
      areaMm2(clip([bar], others, ClipperLib.ClipType.ctIntersection)) > need &&
      areaMm2(clip([bar], loosePaths, ClipperLib.ClipType.ctIntersection)) > needLoose
    // Try the stem at several spots across the piece and keep the shortest one that reaches.
    const across = (from: number, to: number) => {
      const spots = [(from + to) / 2, from + stem / 2, to - stem / 2, from + (to - from) / 4, to - (to - from) / 4]
      return spots.filter((v, i, all) => all.indexOf(v) === i)
    }
    // Each stem starts in the middle of the loose piece so it is anchored in it, then reaches out.
    const grow = (dir: 'up' | 'down' | 'left' | 'right'): Path | null => {
      for (let len = 0.5; len <= sizeMm * 1.2; len += 0.5) {
        const spots = dir === 'up' || dir === 'down' ? across(lb.left / S, lb.right / S) : across(lb.top / S, lb.bottom / S)
        for (const c of spots) {
          const bar =
            dir === 'down'
              ? rect(c - stem / 2, lb.top / S - len, c + stem / 2, ly)
              : dir === 'up'
                ? rect(c - stem / 2, ly, c + stem / 2, lb.bottom / S + len)
                : dir === 'left'
                  ? rect(lb.left / S - len, c - stem / 2, lx, c + stem / 2)
                  : rect(lx, c - stem / 2, lb.right / S + len, c + stem / 2)
          if (bites(bar)) return bar
        }
      }
      return null
    }
    const vertical: 'up' | 'down' = dy < 0 ? 'down' : 'up'
    const sideways: 'left' | 'right' = dx < 0 ? 'left' : 'right'
    const order = Math.abs(dy) >= Math.abs(dx) ? [vertical, sideways] : [sideways, vertical]
    const bar = grow(order[0]) ?? grow(order[1])
    if (!bar) break // cannot reach: leave it rather than add a stray pole
    shape = union([...shape, bar])
  }
  return shape
}

/**
 * Dimensional letters: one colour, no base plate. Each letter is pushed against the one before it
 * so they always overlap; letter heights come from dimHeights (tallest first, the rest mixed).
 */
/**
 * Letters (one Path[] each, floating pieces already joined). With `joined`, each letter slides left
 * until it overlaps the ones before it; otherwise the font's own spacing is kept.
 */
async function layoutLetters(text: string, fontOpt: FontOption, sizeMm: number, joined: boolean, overlapScale = 1): Promise<Path[][]> {
  const clusters = await textClusters(text, fontOpt, sizeMm)
  const style = joined ? 'joined' : 'base'
  const baseOverlap = 0.025 * sizeMm * sizeMm * overlapScale // mm² each letter should share with the previous ones
  const letters: Path[][] = []
  let placed: Path[] = []
  let carry = 0 // mm every following letter is moved by
  for (const raw of clusters) {
    let letter = joinLetterPieces(shift(raw, carry), sizeMm)
    if (style === 'joined' && letters.length > 0) {
      // Thin letters (เ, ไ, i, punctuation) cannot share much area: cap the overlap at 12% of the
      // smaller of the two neighbours so neither one gets swallowed and the word stays readable.
      const prev = letters[letters.length - 1]
      const minOverlap = Math.min(baseOverlap, 0.12 * overlapScale * Math.min(Math.abs(areaMm2(letter)), Math.abs(areaMm2(prev))))
      const overlapAt = (dx: number) => areaMm2(clip(shift(letter, dx), placed, ClipperLib.ClipType.ctIntersection))
      // Letters that already touch firmly (script fonts, tight kerning) stay where the font put them.
      const contact = Math.min(minOverlap, Math.max(2, 0.004 * sizeMm * sizeMm))
      if (overlapAt(0) < contact) {
        // Slide left in coarse steps and stop at the FIRST position that overlaps enough (overlap is not
        // monotonic for slanted/thin letters, so never jump past it), then refine between the last two steps.
        // If the target is never met, fall back to the first firm contact, else the best overlap seen.
        const far = -sizeMm * 1.2
        const step = 0.5
        let dx = 0
        let firstContact: number | null = null
        let best = { dx: 0, o: overlapAt(0) }
        let found = false
        for (let x = -step; x >= far; x -= step) {
          const o = overlapAt(x)
          if (o > best.o) best = { dx: x, o }
          if (firstContact === null && o >= contact) firstContact = x
          if (o >= minOverlap) {
            let lo = x
            let hi = x + step
            for (let i = 0; i < 8; i++) {
              const mid = (lo + hi) / 2
              if (overlapAt(mid) >= minOverlap) lo = mid
              else hi = mid
            }
            dx = lo
            found = true
            break
          }
        }
        if (!found) dx = firstContact ?? best.dx
        letter = shift(letter, dx)
        carry += dx
      }
    }
    letters.push(letter)
    placed = union([...placed, ...letter])
  }
  return letters
}

/**
 * 'joined': one piece, letters pushed into each other, no base.
 * 'base': letters at the font's own spacing on a separate thin base (with the loop) that follows
 *         their outline; two pieces printed apart and glued together, or printed in two colours.
 */
export type DimStyle = 'joined' | 'base'
export const DIM_BASE_THICKNESS = 0.5 // mm
const DIM_BASE_MARGIN = 1.5 // mm the base shows around the letters
const DIM_LIP_HEIGHT = 1.5 // mm the locating rim stands above the base
const DIM_FIT_CLEARANCE = 0.2 // mm per side between a letter and its pocket (FDM press fit)
const DIM_BASE_RING_THICKNESS = 1.5 // mm: thin loop, still thicker than the base so it does not snap

export async function buildDimensional(
  text: string,
  fontOpt: FontOption,
  sizeMm: number,
  ring: RingOptions = DEFAULT_RING,
  style: DimStyle = 'joined',
  seed = 0,
): Promise<KeychainModel | null> {
  const letters = await layoutLetters(text, fontOpt, sizeMm, style === 'joined')
  if (letters.length === 0) return null
  const heights = dimHeights(text, letters.length, seed)

  const all = union(letters.flat())
  const b = ClipperLib.Clipper.GetBounds(all)
  const anchor = ring.side === 'left' || ring.side === 'right' ? sizeMm / 2 : (b.left + b.right) / 2 / S
  const extrudeLetters = (lift: number) => {
    const parts = letters.map((l, i) => {
      const g = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(l)), {
        depth: heights[i],
        bevelEnabled: false,
      })
      if (lift) g.translate(0, 0, lift)
      return g
    })
    return parts.length === 1 ? parts[0] : mergeGeometries(parts)!
  }
  const tallest = Math.max(...heights)

  if (style === 'joined') {
    // Loop + bridge only (no plate); the bridge reaches into the first/last letter to hold on.
    const loopTree = plateOutline(all, ring, anchor, { grow: 0, close: 0, fillHoles: false, ringOnly: true })
    const loop = new THREE.ExtrudeGeometry(treeToShapes(loopTree), { depth: DIM_RING_THICKNESS, bevelEnabled: false })
    return centred(loop, extrudeLetters(0), tallest)
  }

  // Base: letters with gaps closed, grown by a small margin, counters filled, any leftover islands
  // (wide spaces) tied together, so it is one flat piece that follows the word.
  const close = Math.max(2, sizeMm * 0.22)
  let base = offset(offset(offset(all, close), -close), DIM_BASE_MARGIN)
  base = joinLetterPieces(base.filter((p) => ClipperLib.Clipper.Orientation(p)), sizeMm)
  const plate = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(base)), { depth: DIM_BASE_THICKNESS, bevelEnabled: false })
  // Locating rim: everything on the base except a pocket shaped like the letters (plus clearance),
  // so the letters drop in straight and stay put. Slivers too thin to print are removed.
  const pocket = offset(all, DIM_FIT_CLEARANCE)
  let rim = clip(base, pocket, ClipperLib.ClipType.ctDifference)
  rim = offset(offset(rim, -0.25), 0.25)
  const lip = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(rim)), {
    depth: DIM_BASE_THICKNESS + DIM_LIP_HEIGHT, // from the bed up, so it fuses with the plate
    bevelEnabled: false,
  })
  // The thicker loop must stay clear of the letters' footprint so they still sit flat on the base.
  const loopTree = plateOutline(base, ring, anchor, { grow: 0, close: 0, fillHoles: true, ringOnly: true })
  const loopPaths = clip(ClipperLib.Clipper.PolyTreeToPaths(loopTree), offset(all, 0.4), ClipperLib.ClipType.ctDifference)
  const loop = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(loopPaths)), {
    depth: DIM_BASE_RING_THICKNESS,
    bevelEnabled: false,
  })
  return centred(mergeGeometries([plate, lip, loop])!, extrudeLetters(DIM_BASE_THICKNESS), DIM_BASE_THICKNESS + tallest)
}

// ---------------------------------------------------------------------------------------------
// Two-sided keychain: name on the front, logo on the back. Two halves with the same outline are
// printed flat side down (base colour, then a filament change for the raised design) and glued
// back to back, lined up by two pins cut from 1.75 mm filament.

export type BaseShape = 'fit' | 'rounded' | 'circle' | 'oval'

export const TWO_HALF_THICKNESS = 2 // mm per base half
export const TWO_RAISED = 1.5 // mm the design stands on each face
const TWO_MARGIN = 3 // mm between the designs and the edge
export const TWO_PIN_DIAMETER = 2 // mm hole for a 1.75 mm filament pin
export const TWO_PIN_DEPTH = 1.2 // mm into each half

function mirrorX(paths: Path[]): Path[] {
  // Mirroring flips the winding, so reverse each path to keep outers/holes the same way round.
  return paths.map((p) => p.map((q) => ({ X: -q.X, Y: q.Y })).reverse())
}

function centreOn(paths: Path[], cx: number, cy: number): Path[] {
  const dx = Math.round(cx * S)
  const dy = Math.round(cy * S)
  return paths.map((p) => p.map((q) => ({ X: q.X - dx, Y: q.Y - dy })))
}

function boundsMm(paths: Path[]) {
  const b = ClipperLib.Clipper.GetBounds(paths)
  return { minX: b.left / S, maxX: b.right / S, minY: b.top / S, maxY: b.bottom / S }
}

function ellipse(cx: number, cy: number, a: number, b: number, n = 120): Path {
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * Math.PI * 2
    return { X: Math.round((cx + Math.cos(t) * a) * S), Y: Math.round((cy + Math.sin(t) * b) * S) }
  })
}

/** One outline that covers both faces' designs (front coordinates). */
function twoSidedOutline(design: Path[], shape: BaseShape, sizeMm: number): Path[] {
  const b = boundsMm(design)
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  const hw = (b.maxX - b.minX) / 2
  const hh = (b.maxY - b.minY) / 2
  const pts = design.flat().map((q) => [q.X / S, q.Y / S])
  switch (shape) {
    case 'fit': {
      const close = Math.max(2, sizeMm * 0.22)
      const grown = offset(offset(offset(design, close), -close), TWO_MARGIN)
      return joinLetterPieces(grown.filter((p) => ClipperLib.Clipper.Orientation(p)), sizeMm)
    }
    case 'rounded': {
      const r = Math.min(6, hh + TWO_MARGIN)
      const inner = rect(b.minX - TWO_MARGIN + r, b.minY - TWO_MARGIN + r, b.maxX + TWO_MARGIN - r, b.maxY + TWO_MARGIN - r)
      return offset([inner], r)
    }
    case 'circle': {
      const r = Math.max(...pts.map(([x, y]) => Math.hypot(x - cx, y - cy)))
      return [circle(cx, cy, r + TWO_MARGIN, 120)]
    }
    case 'oval': {
      // Smallest ellipse with the design's proportions that still contains every point.
      const k = Math.max(1, ...pts.map(([x, y]) => Math.hypot((x - cx) / Math.max(hw, 1e-6), (y - cy) / Math.max(hh, 1e-6))))
      return [ellipse(cx, cy, hw * k + TWO_MARGIN, hh * k + TWO_MARGIN)]
    }
  }
}

/** Two pin spots on the horizontal centre line, well inside the outline (away from the edge and the loop). */
function pinSpots(outline: Path[]): [number, number][] {
  const inner = offset(outline, -(TWO_PIN_DIAMETER / 2 + 2))
  if (inner.length === 0) return []
  const b = boundsMm(inner)
  const y = (b.minY + b.maxY) / 2
  const inside = (x: number) => inner.some((p) => ClipperLib.Clipper.PointInPolygon({ X: Math.round(x * S), Y: Math.round(y * S) }, p) === 1)
  let left: number | null = null
  let right: number | null = null
  for (let x = b.minX; x <= b.maxX; x += 0.25) if (inside(x)) { left = x; break }
  for (let x = b.maxX; x >= b.minX; x -= 0.25) if (inside(x)) { right = x; break }
  if (left === null || right === null) return []
  if (right - left < TWO_PIN_DIAMETER * 3) return [[(left + right) / 2, y]]
  // Pull the pins in a little from the extremes so they sit in solid plastic.
  const inset = Math.min(3, (right - left) / 6)
  return [
    [left + inset, y],
    [right - inset, y],
  ]
}

/** One half as printed: plate (with blind pin holes from the bed side) and the raised design on top. */
function half(outline: Path[], design: Path[], pins: [number, number][]) {
  const holes = pins.map(([x, y]) => circle(x, y, TWO_PIN_DIAMETER / 2, 32))
  const lower = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(holes.length ? clip(outline, holes, ClipperLib.ClipType.ctDifference) : outline)), {
    depth: TWO_PIN_DEPTH + 0.3,
    bevelEnabled: false,
  })
  // Upper layer overlaps the lower one so the two fuse; it closes the holes at TWO_PIN_DEPTH.
  const upper = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(outline)), {
    depth: TWO_HALF_THICKNESS - TWO_PIN_DEPTH,
    bevelEnabled: false,
  })
  upper.translate(0, 0, TWO_PIN_DEPTH)
  const top = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(design)), { depth: TWO_RAISED, bevelEnabled: false })
  top.translate(0, 0, TWO_HALF_THICKNESS)
  return { plate: mergeGeometries([lower, upper])!, top }
}

/**
 * `front`: raised outline for the front (text), `back`: raised outline for the back (logo) as it
 * reads on the back face. Both are centred on each other.
 */
export function buildTwoSided(
  front: Path[],
  back: Path[],
  shape: BaseShape,
  sizeMm: number,
  ring: RingOptions = DEFAULT_RING,
): KeychainModel | null {
  if (front.length === 0 && back.length === 0) return null
  const centre = (p: Path[]) => {
    if (p.length === 0) return p
    const b = boundsMm(p)
    return centreOn(p, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2)
  }
  const f = centre(front)
  const bk = centre(back)
  // Seen from the front, the back design is mirrored.
  const backSeenFromFront = mirrorX(bk)
  const both = union([...f, ...backSeenFromFront])
  const base = twoSidedOutline(both, shape, sizeMm)
  const bb = boundsMm(base)
  const anchor = ring.side === 'left' || ring.side === 'right' ? (bb.minY + bb.maxY) / 2 : (bb.minX + bb.maxX) / 2
  const outline = ClipperLib.Clipper.PolyTreeToPaths(plateOutline(base, ring, anchor, { grow: 0, close: 0, fillHoles: true }))
  const pins = pinSpots(base)

  const frontHalf = half(outline, f, pins)
  // The back half is printed face up too, so it is the mirror image of the outline with the logo reading normally.
  const backHalf = half(mirrorX(outline), bk, pins.map(([x, y]) => [-x, y] as [number, number]))

  // Assembled: the back half turned over (rotate about Y) under the front half.
  const turn = new THREE.Matrix4().makeRotationY(Math.PI)
  const backPlate = backHalf.plate.clone().applyMatrix4(turn)
  const backTop = backHalf.top.clone().applyMatrix4(turn)

  frontHalf.plate.computeBoundingBox()
  const box = frontHalf.plate.boundingBox!
  const cx = (box.min.x + box.max.x) / 2
  const cy = (box.min.y + box.max.y) / 2
  for (const g of [frontHalf.plate, frontHalf.top, backPlate, backTop]) g.translate(-cx, -cy, 0)
  // Printed back half is mirrored in x, so its centring shift is mirrored too.
  for (const g of [backHalf.plate, backHalf.top]) g.translate(cx, -cy, 0)

  return {
    plate: frontHalf.plate,
    text: frontHalf.top,
    width: box.max.x - box.min.x,
    length: box.max.y - box.min.y,
    height: 2 * (TWO_HALF_THICKNESS + TWO_RAISED),
    back: { plate: backPlate, text: backTop, printPlate: backHalf.plate, printText: backHalf.top },
  }
}

/** Front text outline for the two-sided keychain (merged letters, font units already in mm). */
export async function textOutline(text: string, fontOpt: FontOption, sizeMm: number): Promise<Path[]> {
  return union(await textOutlines(text, fontOpt, sizeMm))
}

// ---------------------------------------------------------------------------------------------
// Griptok top: one line of dimensional letters warped to fill the whole disc, like a fisheye:
// the middle letters stretch from the top of the circle to the bottom, the end letters bow
// to follow its left and right edges. The letters sit in the locating pocket of a round base
// that is glued onto a ready-made Ø35 mm grip.

export const GRIP_DIAMETER = 35 // mm, the grip it is glued on
export const GRIP_LETTER_HEIGHT = 4 // mm, all letters the same: reads clearer at this size
export const GRIP_MAX_LETTERS = 12
export const GRIP_MAX_LINES = 3
const GRIP_FLOOR = 1 // mm base floor
const GRIP_LIP = 1.2 // mm rim above the floor
const GRIP_WALL = 1.5 // mm from the disc edge to the letters (rim wall + fit clearance)
const GRIP_OVERLAP_SCALE = 0.35 // letters on a griptok only need to hold, not sink into each other
const GRIP_OVERFLOW = 1.04 // the warp reaches slightly past the circle; the round trim cuts it off
// How far across the circle the word reaches (1 = edge to edge). Below 1 the end letters keep
// some height instead of being squeezed to a point at the far left and right.
const GRIP_SPREAD = 0.9

const THAI_MARK = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/

/** Spacing (non-mark) characters: Thai vowel/tone marks above or below do not count as letters. */
export function countLetters(text: string): number {
  return Array.from(text.replace(/\s/g, '')).filter((ch) => !THAI_MARK.test(ch)).length
}

/** Add points so no edge is longer than maxMm (needed before warping straight edges). */
function densify(paths: Path[], maxMm: number): Path[] {
  const max = maxMm * S
  return paths.map((p) => {
    const out: Path = []
    p.forEach((a, i) => {
      const b = p[(i + 1) % p.length]
      const n = Math.max(1, Math.ceil(Math.hypot(b.X - a.X, b.Y - a.Y) / max))
      for (let k = 0; k < n; k++) out.push({ X: Math.round(a.X + ((b.X - a.X) * k) / n), Y: Math.round(a.Y + ((b.Y - a.Y) * k) / n) })
    })
    return out
  })
}

export interface GriptokModel extends KeychainModel {
  diameter: number
  lineCount: number
}

const GRIP_LINE_GAP = 1.2 // mm between lines on a multi-line griptok (a rim wall stands in it)
const GRIP_BAND_SPREAD = 0.97 // share of the band's widest row a line spans

/**
 * Vertical position inside a line: the letter body (baseline to capital height) gets the room,
 * whatever sits above (Thai marks, ascenders) or below (descenders, tails) is squeezed to half scale.
 * Returns 0..1 from the bottom of the line to the top.
 */
function lineHeightMap(lb: ReturnType<typeof boundsMm>, cap: number) {
  const below = Math.max(0, -lb.minY)
  const above = Math.max(0, lb.maxY - cap)
  const weight = below * 0.5 + cap + above * 0.5
  return (y: number) =>
    y < 0 ? ((y - lb.minY) * 0.5) / weight : y <= cap ? (below * 0.5 + y) / weight : (below * 0.5 + cap + (y - cap) * 0.5) / weight
}

export async function buildGriptok(text: string, fontOpt: FontOption): Promise<GriptokModel | null> {
  // One word: fisheye over the whole disc. Several words (space or Enter): one line each, every
  // line warped to fill its own band of the circle, like a stamp.
  const lines = text.split(/\s+/).filter(Boolean).slice(0, GRIP_MAX_LINES)
  if (lines.length === 0) return null
  const REF = 20 // lay out at 20 mm (same joining rules as the keychains), then warp
  const laid = (await Promise.all(lines.map((l) => layoutLetters(l, fontOpt, REF, true, GRIP_OVERLAP_SCALE)))).filter((l) => l.length > 0)
  if (laid.length === 0) return null

  const R = GRIP_DIAMETER / 2 - GRIP_WALL
  const Re = R * GRIP_OVERFLOW
  const arc = (x: number) => Math.sqrt(Math.max(Re * Re - x * x, 0)) // circle's half height at x
  const chord = (y: number) => Math.sqrt(Math.max(Re * Re - y * y, 0)) // circle's half width at y
  const n = laid.length
  const bandH = (2 * Re - (n - 1) * GRIP_LINE_GAP) / n

  const warpLine = (line: Path[][], i: number): Path[][] => {
    const lb = boundsMm(union(line.flat()))
    const w = lb.maxX - lb.minX
    const vOf = lineHeightMap(lb, REF)
    const top = Re - i * (bandH + GRIP_LINE_GAP)
    const bottom = top - bandH
    const map = (x: number, y: number): [number, number] => {
      const u = (x - lb.minX) / w
      const v = vOf(y)
      if (n === 1) {
        // Fisheye: x spreads linearly across the circle, the full height maps onto the circle's
        // height at that x (end letters keep some height thanks to GRIP_SPREAD).
        const X = (2 * u - 1) * Re * GRIP_SPREAD
        return [X, (2 * v - 1) * arc(X)]
      }
      // Band: the line keeps upright letters and spans the circle's width at the band's widest
      // row; each column is then stretched between the band edges, which follow the circle where
      // the band meets it (top line: curved top, bottom line: curved bottom).
      const widest = Math.min(Math.max(0, bottom), top) // band row closest to the centre
      const X = (2 * u - 1) * chord(widest) * GRIP_BAND_SPREAD
      const lo = Math.max(bottom, -arc(X))
      const hi = Math.min(top, arc(X))
      return [X, lo + v * (hi - lo)]
    }
    return line.map((l) =>
      densify(l, Math.min(w, lb.maxY - lb.minY) / 60).map((p) =>
        p.map((q) => {
          const [X, Y] = map(q.X / S, q.Y / S)
          return { X: Math.round(X * S), Y: Math.round(Y * S) }
        }),
      ),
    )
  }

  const disc = [circle(0, 0, R, 160)]
  const band = Math.min(R, bandH) // stem sizes for joining pieces
  const letters: Path[][] = []
  const lineOfLetter: number[] = []
  laid.forEach((line, i) => {
    for (const l of warpLine(line, i)) {
      // Trim to the circle, drop crumbs the trim leaves, re-join what is left of the letter.
      const kept = clip(union(l), disc, ClipperLib.ClipType.ctIntersection).filter(
        (p) => Math.abs(ClipperLib.Clipper.Area(p)) / (S * S) >= 0.6 || !ClipperLib.Clipper.Orientation(p),
      )
      if (kept.some((p) => ClipperLib.Clipper.Orientation(p))) {
        // Remove hair-thin spikes the trim can leave (too thin to print anyway).
        const clean = offset(offset(kept, -0.1), 0.1)
        letters.push(joinLetterPieces(clean.length ? clean : kept, band / 2))
        lineOfLetter.push(i)
      }
    }
  })
  if (letters.length === 0) return null

  // Each line must print as one piece: a letter that touches none of the ones before it on its line
  // gets a stem. (Lines are separate pieces; each sits in its own pocket.)
  let placed: Path[] = []
  let lineSoFar: Path[] = []
  letters.forEach((l, i) => {
    if (i > 0 && lineOfLetter[i] !== lineOfLetter[i - 1]) lineSoFar = []
    if (lineSoFar.length && areaMm2(clip(l, lineSoFar, ClipperLib.ClipType.ctIntersection)) < 0.3) {
      const joined = joinLetterPieces([...lineSoFar, ...l], band / 2)
      letters[i] = union([...l, ...clip(clip(joined, lineSoFar, ClipperLib.ClipType.ctDifference), disc, ClipperLib.ClipType.ctIntersection)])
    }
    lineSoFar = union([...lineSoFar, ...letters[i]])
    placed = union([...placed, ...letters[i]])
  })
  const word = placed

  const base = [circle(0, 0, GRIP_DIAMETER / 2, 160)]
  let rim = clip(base, offset(word, DIM_FIT_CLEARANCE), ClipperLib.ClipType.ctDifference)
  rim = offset(offset(rim, -0.25), 0.25)
  const floor = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(base)), { depth: GRIP_FLOOR, bevelEnabled: false })
  const lip = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(rim)), { depth: GRIP_FLOOR + GRIP_LIP, bevelEnabled: false })
  // One solid per line (lines can take different colours and be printed separately).
  const lineCount = Math.max(...lineOfLetter) + 1
  const lineParts = Array.from({ length: lineCount }, (_, li) => {
    const outline = union(letters.filter((_, j) => lineOfLetter[j] === li).flat())
    const g = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(outline)), { depth: GRIP_LETTER_HEIGHT, bevelEnabled: false })
    g.translate(0, 0, GRIP_FLOOR)
    return g
  })
  const body = lineParts.length === 1 ? lineParts[0].clone() : mergeGeometries(lineParts)!
  // The disc is centred on the origin and the letters lie inside it, so centred() moves nothing
  // and the per-line copies stay aligned with the merged letters.
  const model = centred(mergeGeometries([floor, lip])!, body, GRIP_FLOOR + GRIP_LETTER_HEIGHT)
  return { ...model, parts: lineParts, diameter: GRIP_DIAMETER, lineCount }
}

// ---------------------------------------------------------------------------------------------
// Clicker name keychain: a housing that holds a keyboard switch (Cherry MX style) and a keycap-
// like lid with the name. Housing: floor, cavity for the switch body, a 1.5 mm "plate" with the
// 14 mm hole the switch clips into, and a low wall around the lid; a big round loop on the left.
// Lid: plate with the name raised on top, a cross socket boss underneath and a closed skirt
// round the edge (clear of the switch). It prints name up: boss and skirt stand on the bed, the
// plate bridges between them, and the name colour is a filament change at one layer height.

export interface ClickerParams {
  /** Square hole the switch clips into, mm (MX: 14). */
  hole: number
  /** Plate thickness at the hole, mm (MX: 1.5). */
  plate: number
  /** Room below the plate top for the switch body + pins, mm. */
  below: number
  /** Clip undercut: square cavity under the plate, mm. */
  undercut: number
  /** Stem top above the plate top, mm. */
  stemTop: number
  /** Cross socket: arm length / arm width / depth, and the boss around it, mm. */
  crossArm: number
  crossWidth: number
  socketDepth: number
  boss: number
}

/** Usual Cherry MX figures; the shop measures its switches and adjusts. */
export const MX_DEFAULTS: ClickerParams = {
  hole: 14.0,
  plate: 1.5,
  below: 8.8,
  undercut: 15.2,
  stemTop: 10.2,
  crossArm: 4.15,
  crossWidth: 1.35,
  socketDepth: 3.6,
  boss: 5.6,
}

export const CLICKER_LENGTH = 40 // mm, fixed body length
export const CLICKER_WIDTH = 21 // mm
const CLICKER_RADIUS = 6
const CLICKER_FLOOR = 1.2
const CLICKER_WALL = 1.6 // wall around the lid
const CLICKER_WALL_ABOVE = 6 // wall height above the plate (v1)
const CLICKER_SKIRT_OVERLAP = 3 // v2: the wall rises this far above the lid skirt's bottom edge at rest
const CLICKER_LID_CLEAR = 0.4 // gap between lid and wall
const CLICKER_LID = 3 // lid plate thickness
const CLICKER_NAME = 1.2 // name raised on the lid
const CLICKER_LEG = 1.2 // lid skirt wall thickness
const CLICKER_SWITCH_CLEAR = 0.8 // skirt keeps this far outside the plate hole (switch top housing)
const CLICKER_PLATE_GAP = 6 // mm between base and lid in the combined print file
const CLICKER_NAME_MARGIN = 2 // mm between the name and the lid edge
const CLICKER_RING_OUTER = 5 // loop radius (2.5 mm of plastic around the hole)
const CLICKER_RING_INNER = 2.5 // Ø5 mm hole
const CLICKER_RING_THICK = 4

export interface ClickerModel extends KeychainModel {
  /** Print-ready pieces: housing as is, lid name up (lid + name), and both on one plate. */
  print: {
    base: THREE.BufferGeometry
    lid: THREE.BufferGeometry
    all: THREE.BufferGeometry
    /** Lid without the name and the name alone, both as printed (for the colour 3MF). */
    lidBody: THREE.BufferGeometry
    lidName?: THREE.BufferGeometry
  }
  nameHeight: number
  /** Height on the printed lid where the name starts (filament change), mm. */
  colorChangeAt: number
}

function scaleAbout(paths: Path[], k: number, cx: number, cy: number): Path[] {
  return paths.map((p) => p.map((q) => ({ X: Math.round((q.X / S - cx) * k * S), Y: Math.round((q.Y / S - cy) * k * S) })))
}

function slab(paths: Path[], z0: number, z1: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(treeToShapes(treeFromPaths(paths)), { depth: z1 - z0, bevelEnabled: false })
  g.translate(0, 0, z0)
  return g
}

function square(side: number): Path {
  return rect(-side / 2, -side / 2, side / 2, side / 2)
}

function clickerBody(): Path[] {
  const L = CLICKER_LENGTH
  const W = CLICKER_WIDTH
  return offset([rect(-L / 2 + CLICKER_RADIUS, -W / 2 + CLICKER_RADIUS, L / 2 - CLICKER_RADIUS, W / 2 - CLICKER_RADIUS)], CLICKER_RADIUS)
}

const clickerLid = () => offset(clickerBody(), -(CLICKER_WALL + CLICKER_LID_CLEAR))

/**
 * v2 clicker. The lid carries `text` fitted to its face, or `design` (raised paths already
 * placed on the lid, e.g. from buildClickerArt) when given.
 */
export async function buildClicker(
  text: string,
  fontOpt: FontOption,
  p: ClickerParams = MX_DEFAULTS,
  design?: Path[],
): Promise<ClickerModel | null> {
  const L = CLICKER_LENGTH
  const body = clickerBody()
  const lidOutline = clickerLid()

  // Housing: the wall comes up past the lid skirt's bottom edge so no gap shows.
  const P = CLICKER_FLOOR + p.below // plate top
  const wallAbove = Math.max(CLICKER_WALL_ABOVE, p.stemTop - p.socketDepth + CLICKER_SKIRT_OVERLAP)
  const cx = -L / 2 - CLICKER_RING_OUTER + 1.5
  const ring = clip(
    [circle(cx, 0, CLICKER_RING_OUTER, 96), rect(cx, -2.5, -L / 2 + 3, 2.5)],
    [circle(cx, 0, CLICKER_RING_INNER, 96)],
    ClipperLib.ClipType.ctDifference,
  )
  const housing = mergeGeometries([
    slab(body, 0, CLICKER_FLOOR),
    slab(clip(body, [square(p.undercut)], ClipperLib.ClipType.ctDifference), CLICKER_FLOOR, P - p.plate),
    slab(clip(body, [square(p.hole)], ClipperLib.ClipType.ctDifference), P - p.plate, P),
    slab(clip(body, offset(body, -CLICKER_WALL), ClipperLib.ClipType.ctDifference), P, P + wallAbove),
    slab(union(ring), 0, CLICKER_RING_THICK),
  ])!

  // Name, fitted to the lid face
  let name: Path[] = design ?? []
  if (!design && text.trim()) {
    const raw = await textOutline(text.trim(), fontOpt, 10)
    if (raw.length) {
      const nb = boundsMm(raw)
      const lb = boundsMm(lidOutline)
      const k = Math.min(
        (lb.maxX - lb.minX - 2 * CLICKER_NAME_MARGIN) / (nb.maxX - nb.minX),
        (lb.maxY - lb.minY - 2 * CLICKER_NAME_MARGIN) / (nb.maxY - nb.minY),
      )
      name = scaleAbout(raw, k, (nb.minX + nb.maxX) / 2, (nb.minY + nb.maxY) / 2)
    }
  }
  const nameHeight = name.length ? boundsMm(name).maxY - boundsMm(name).minY : 0

  // Lid (assembled position: its underside rests on the stem top)
  const c0 = P + p.stemTop
  const top = c0 + CLICKER_LID
  const cross = union([
    rect(-p.crossArm / 2, -p.crossWidth / 2, p.crossArm / 2, p.crossWidth / 2),
    rect(-p.crossWidth / 2, -p.crossArm / 2, p.crossWidth / 2, p.crossArm / 2),
  ])
  const bossRing = clip([circle(0, 0, p.boss / 2, 48)], cross, ClipperLib.ClipType.ctDifference)
  // Skirt: a closed rim all round the lid, thinned on the inside next to the switch top so the
  // lid can travel down past it.
  const sw = p.hole / 2 + CLICKER_SWITCH_CLEAR
  const legs = clip(
    lidOutline,
    union([...offset(lidOutline, -CLICKER_LEG), rect(-sw, -sw, sw, sw)]),
    ClipperLib.ClipType.ctDifference,
  )
  const foot = c0 - p.socketDepth
  const lid = mergeGeometries([slab(bossRing, foot, c0), slab(legs, foot, c0), slab(lidOutline, c0, top)])!
  const nameGeo = name.length ? slab(name, top, top + CLICKER_NAME) : new THREE.BufferGeometry()

  // Print-ready copies: lid name up with its feet on the bed; combined plate beside the base.
  const lidPrint = name.length ? mergeGeometries([lid, nameGeo])! : lid.clone()
  lidPrint.translate(0, 0, -foot)
  housing.computeBoundingBox()
  const hb = housing.boundingBox!
  const lidB = boundsMm(lidOutline)
  const lidOnPlate = lidPrint.clone()
  lidOnPlate.translate(0, hb.max.y + CLICKER_PLATE_GAP - lidB.minY, 0)
  const all = mergeGeometries([housing, lidOnPlate])!
  lidOnPlate.dispose()

  const height = name.length ? top + CLICKER_NAME : top
  return {
    plate: housing,
    text: name.length ? mergeGeometries([lid, nameGeo])! : lid,
    parts: name.length ? [lid, nameGeo] : [lid],
    width: hb.max.x - hb.min.x,
    length: hb.max.y - hb.min.y,
    height,
    print: {
      base: housing,
      lid: lidPrint,
      all,
      lidBody: lid.clone().translate(0, 0, -foot),
      lidName: name.length ? nameGeo.clone().translate(0, 0, -foot) : undefined,
    },
    nameHeight,
    colorChangeAt: top - foot,
  }
}

// ---------------------------------------------------------------------------------------------
// Clicker v3: a line drawing (traced from a picture) on the lid, with short text set inside it.

export const CLICKER_ART_LINE = 0.9 // mm line width when a solid picture is turned into lines
const CLICKER_ART_GAP = 0.7 // mm between the text and the lines
const CLICKER_ART_MARGIN = 1.2 // mm between the drawing and the lid edge

export type ClickerArtMode = 'outline' | 'asis'
/**
 * 'inside': text in the biggest open area of the drawing, as large as fits there.
 * 'cut': text big in the middle, lines cut away round it.
 * 'auto': inside when it can be at least CLICKER_AUTO_TEXT tall, else grown to that and lines cut round it.
 */
export type ClickerTextPlace = 'auto' | 'inside' | 'cut'
const CLICKER_AUTO_TEXT = 4.5 // mm
const CLICKER_CUT_TEXT = 0.42 // 'cut' text height as a share of the lid height

/** Outer contours only (holes filled). */
function fillHoles(paths: Path[]): Path[] {
  return union(paths.filter((q) => ClipperLib.Clipper.Orientation(q)))
}

export interface ClickerArtModel extends ClickerModel {
  /** Text height on the lid, mm (0 when it did not fit). */
  textHeight: number
}

/**
 * `traced`: picture outlines in mm (any scale). 'outline' turns solid areas into lines of
 * CLICKER_ART_LINE; 'asis' keeps the picture's own strokes. The text goes into the biggest
 * open area inside the drawing, as large as fits.
 */
export async function buildClickerArt(
  traced: Path[],
  text: string,
  fontOpt: FontOption,
  mode: ClickerArtMode,
  place: ClickerTextPlace = 'auto',
  p: ClickerParams = MX_DEFAULTS,
): Promise<ClickerArtModel | null> {
  const lid = clickerLid()
  const lb = boundsMm(lid)
  const tb = boundsMm(traced)
  const k = Math.min(
    (lb.maxX - lb.minX - 2 * CLICKER_ART_MARGIN) / (tb.maxX - tb.minX),
    (lb.maxY - lb.minY - 2 * CLICKER_ART_MARGIN) / (tb.maxY - tb.minY),
  )
  const fitted = union(scaleAbout(traced, k, (tb.minX + tb.maxX) / 2, (tb.minY + tb.maxY) / 2))
  let lines = mode === 'outline' ? clip(fitted, offset(fitted, -CLICKER_ART_LINE), ClipperLib.ClipType.ctDifference) : fitted
  if (!lines.length) return null

  let words: Path[] = []
  let textHeight = 0
  const raw = text.trim() ? await textOutline(text.trim(), fontOpt, 10) : []
  if (raw.length) {
    const nb = boundsMm(raw)
    const nh = nb.maxY - nb.minY
    const aspect = (nb.maxX - nb.minX) / nh
    const db = boundsMm(lines)
    // Biggest the text may be: CLICKER_CUT_TEXT of the lid height, and not wider than 70 % of the drawing.
    const maxH = Math.min((lb.maxY - lb.minY) * CLICKER_CUT_TEXT, ((db.maxX - db.minX) * 0.7) / aspect)
    let h: number
    let cx = (db.minX + db.maxX) / 2
    let cy = (db.minY + db.maxY) / 2
    let theta = 0
    if (place === 'cut') {
      h = maxH
    } else {
      const room = clip(offset(fillHoles(lines), -CLICKER_ART_GAP), offset(lines, CLICKER_ART_GAP), ClipperLib.ClipType.ctDifference)
      const strip = longestStrip(room, aspect, 15, 0.1, 1)
      const fit = strip.size * 0.95
      if (strip.size > 0) {
        cx = strip.cx
        cy = strip.cy
      }
      if (place === 'inside' || fit >= CLICKER_AUTO_TEXT) {
        h = fit
        theta = strip.theta
      } else {
        h = Math.min(maxH, CLICKER_AUTO_TEXT) // grow it and cut the lines round it
      }
    }
    if (h > 0) {
      // Keep the whole word on the lid.
      const hw = (h * aspect) / 2
      const hh = h / 2
      cx = Math.min(Math.max(cx, lb.minX + 1 + hw), lb.maxX - 1 - hw)
      cy = Math.min(Math.max(cy, lb.minY + 1 + hh), lb.maxY - 1 - hh)
      const kt = h / nh
      const c = Math.cos(theta)
      const sn = Math.sin(theta)
      const ncx = (nb.minX + nb.maxX) / 2
      const ncy = (nb.minY + nb.maxY) / 2
      words = transform(raw, (x, y) => {
        const u = (x - ncx) * kt
        const v = (y - ncy) * kt
        return [cx + u * c - v * sn, cy + u * sn + v * c]
      })
      textHeight = h
      // Cut a smoothed region round the whole word (so no line bits stay between letters), then
      // drop slivers and crumbs the cut leaves behind.
      const cutter = offset(offset(words, 2), -(2 - CLICKER_ART_GAP))
      const minArea = 1.5 * S * S
      lines = offset(offset(clip(lines, cutter, ClipperLib.ClipType.ctDifference), -0.2), 0.2).filter(
        (q) => Math.abs(ClipperLib.Clipper.Area(q)) >= minArea,
      )
    }
  }
  const m = await buildClicker('', fontOpt, p, union([...lines, ...words]))
  return m ? { ...m, textHeight } : null
}

export interface ClickerV1Model extends KeychainModel {
  print: { base: THREE.BufferGeometry; lid: THREE.BufferGeometry; name: THREE.BufferGeometry }
  nameHeight: number
}

const CLICKER_V1_NAME_POCKET = 0.6 // name pocket depth in the lid
const CLICKER_V1_NAME = 1.6 // name piece thickness (stands 1 mm proud)

/** Version 1 (kept for comparison): lid printed upside down, name a separate piece glued into a pocket. */
export async function buildClickerV1(text: string, fontOpt: FontOption, p: ClickerParams = MX_DEFAULTS): Promise<ClickerV1Model | null> {
  const L = CLICKER_LENGTH
  const W = CLICKER_WIDTH
  const body = offset([rect(-L / 2 + CLICKER_RADIUS, -W / 2 + CLICKER_RADIUS, L / 2 - CLICKER_RADIUS, W / 2 - CLICKER_RADIUS)], CLICKER_RADIUS)
  const lidOutline = offset(body, -(CLICKER_WALL + CLICKER_LID_CLEAR))

  // Housing
  const P = CLICKER_FLOOR + p.below // plate top
  const cx = -L / 2 - CLICKER_RING_OUTER + 1.5
  const ring = clip(
    [circle(cx, 0, CLICKER_RING_OUTER, 96), rect(cx, -2.5, -L / 2 + 3, 2.5)],
    [circle(cx, 0, CLICKER_RING_INNER, 96)],
    ClipperLib.ClipType.ctDifference,
  )
  const housing = mergeGeometries([
    slab(body, 0, CLICKER_FLOOR),
    slab(clip(body, [square(p.undercut)], ClipperLib.ClipType.ctDifference), CLICKER_FLOOR, P - p.plate),
    slab(clip(body, [square(p.hole)], ClipperLib.ClipType.ctDifference), P - p.plate, P),
    slab(clip(body, offset(body, -CLICKER_WALL), ClipperLib.ClipType.ctDifference), P, P + CLICKER_WALL_ABOVE),
    slab(union(ring), 0, CLICKER_RING_THICK),
  ])!

  // Name, fitted to the lid face
  let name: Path[] = []
  if (text.trim()) {
    const raw = await textOutline(text.trim(), fontOpt, 10)
    if (raw.length) {
      const nb = boundsMm(raw)
      const lb = boundsMm(lidOutline)
      const k = Math.min(
        (lb.maxX - lb.minX - 2 * CLICKER_NAME_MARGIN) / (nb.maxX - nb.minX),
        (lb.maxY - lb.minY - 2 * CLICKER_NAME_MARGIN) / (nb.maxY - nb.minY),
      )
      name = scaleAbout(raw, k, (nb.minX + nb.maxX) / 2, (nb.minY + nb.maxY) / 2)
    }
  }
  const nameHeight = name.length ? boundsMm(name).maxY - boundsMm(name).minY : 0

  // Lid (assembled position: its underside rests on the stem top)
  const c0 = P + p.stemTop
  const top = c0 + CLICKER_LID
  const cross = union([
    rect(-p.crossArm / 2, -p.crossWidth / 2, p.crossArm / 2, p.crossWidth / 2),
    rect(-p.crossWidth / 2, -p.crossArm / 2, p.crossWidth / 2, p.crossArm / 2),
  ])
  const bossRing = clip([circle(0, 0, p.boss / 2, 48)], cross, ClipperLib.ClipType.ctDifference)
  const lidParts = [
    slab(bossRing, c0 - p.socketDepth, c0),
    slab(lidOutline, c0, top - CLICKER_V1_NAME_POCKET),
    slab(name.length ? clip(lidOutline, offset(name, DIM_FIT_CLEARANCE), ClipperLib.ClipType.ctDifference) : lidOutline, top - CLICKER_V1_NAME_POCKET, top),
  ]
  const lid = mergeGeometries(lidParts)!
  const nameGeo = name.length ? slab(name, top - CLICKER_V1_NAME_POCKET, top - CLICKER_V1_NAME_POCKET + CLICKER_V1_NAME) : new THREE.BufferGeometry()

  // Print-ready copies
  const flip = new THREE.Matrix4().makeRotationX(Math.PI)
  const lidPrint = lid.clone().applyMatrix4(flip)
  lidPrint.computeBoundingBox()
  lidPrint.translate(0, 0, -lidPrint.boundingBox!.min.z)
  const namePrint = nameGeo.clone()
  if (name.length) {
    namePrint.computeBoundingBox()
    namePrint.translate(0, 0, -namePrint.boundingBox!.min.z)
  }

  housing.computeBoundingBox()
  const hb = housing.boundingBox!
  const height = (name.length ? top - CLICKER_V1_NAME_POCKET + CLICKER_V1_NAME : top)
  return {
    plate: housing,
    text: name.length ? mergeGeometries([lid, nameGeo])! : lid,
    parts: name.length ? [lid, nameGeo] : [lid],
    width: hb.max.x - hb.min.x,
    length: hb.max.y - hb.min.y,
    height,
    print: { base: housing, lid: lidPrint, name: namePrint },
    nameHeight,
  }
}

// ---------------------------------------------------------------------------------------------
// Big letter keychain: one chunky initial, fixed size, with the full name raised along its
// longest straight stroke (found automatically), and the loop at the top of the letter.

export const BIG_CAP = 55 // mm capital height of the big letter
export const BIG_THICK = 7 // mm
const BIG_NAME_RAISE = 1.2 // mm the name stands on the letter
const BIG_NAME_INSET = 1.6 // mm the name keeps from the letter's edges
const BIG_PX = 0.5 // mm raster step for the stroke search

/**
 * The longest straight band inside the shape for text of the given width/height ratio:
 * tries every direction (text never upside down) and every band height, returns the band
 * centre, direction and the text height that fits best.
 */
function longestStrip(shape: Path[], aspect: number, maxDeg = 90, px = BIG_PX, minMm = 3) {
  let best = { size: 0, theta: 0, cx: 0, cy: 0 }
  for (let deg = -maxDeg; deg <= maxDeg; deg += 5) {
    const t = (deg * Math.PI) / 180
    const c = Math.cos(t)
    const s = Math.sin(t)
    // Rotate the shape by -t so the candidate direction becomes horizontal.
    const rot = shape.map((p) => p.map((q) => ({ x: (q.X / S) * c + (q.Y / S) * s, y: -(q.X / S) * s + (q.Y / S) * c })))
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of rot)
      for (const q of p) {
        minX = Math.min(minX, q.x)
        maxX = Math.max(maxX, q.x)
        minY = Math.min(minY, q.y)
        maxY = Math.max(maxY, q.y)
      }
    const cols = Math.ceil((maxX - minX) / px) + 1
    const rows = Math.ceil((maxY - minY) / px) + 1
    // Scanline fill (even-odd) of the rotated shape.
    const inside = new Uint8Array(cols * rows)
    for (let r = 0; r < rows; r++) {
      const y = minY + (r + 0.5) * px
      const xs: number[] = []
      for (const p of rot)
        for (let i = 0; i < p.length; i++) {
          const a = p[i]
          const b = p[(i + 1) % p.length]
          if (a.y <= y !== b.y <= y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x))
        }
      xs.sort((u, v) => u - v)
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k] - minX) / px - 0.5))
        const c1 = Math.min(cols - 1, Math.floor((xs[k + 1] - minX) / px - 0.5))
        for (let col = c0; col <= c1; col++) inside[r * cols + col] = 1
      }
    }
    // up[r][c] = how many inside pixels in a row from r downwards (a vertical run).
    const run = new Uint16Array(cols * rows)
    for (let r = rows - 1; r >= 0; r--)
      for (let col = 0; col < cols; col++) run[r * cols + col] = inside[r * cols + col] ? 1 + (r + 1 < rows ? run[(r + 1) * cols + col] : 0) : 0
    for (let hPx = Math.max(2, Math.round(minMm / px)); hPx <= rows; hPx += 2) {
      for (let r = 0; r + hPx <= rows; r++) {
        let len = 0
        for (let col = 0; col <= cols; col++) {
          if (col < cols && run[r * cols + col] >= hPx) {
            len++
            continue
          }
          if (len > 0) {
            const h = hPx * px
            const w = len * px
            const size = Math.min(h, w / aspect) // text height that fits this band
            if (size > best.size) {
              const bx = minX + (col - len / 2) * px
              const by = minY + (r + hPx / 2) * px
              best = { size, theta: t, cx: bx * c - by * s, cy: bx * s + by * c }
            }
          }
          len = 0
        }
      }
    }
  }
  return best
}

function transform(paths: Path[], f: (x: number, y: number) => [number, number]): Path[] {
  return paths.map((p) =>
    p.map((q) => {
      const [x, y] = f(q.X / S, q.Y / S)
      return { X: Math.round(x * S), Y: Math.round(y * S) }
    }),
  )
}

export interface BigLetterModel extends KeychainModel {
  nameHeight: number
}

export async function buildBigLetter(
  letter: string,
  fontOpt: FontOption,
  name: string,
  ring: RingOptions = { side: 'top', holeDiameter: 5 },
): Promise<BigLetterModel | null> {
  const raw = union(await textOutlines(letter, fontOpt, BIG_CAP))
  if (raw.length === 0) return null
  const lb = boundsMm(raw)
  const shape = centreOn(raw, (lb.minX + lb.maxX) / 2, (lb.minY + lb.maxY) / 2)
  const b = boundsMm(shape)

  // Name along the longest stroke.
  let namePaths: Path[] = []
  let nameHeight = 0
  if (name.trim()) {
    const kanit = FONTS.find((f) => f.id === 'kanit')!
    const nraw = await textOutline(name.trim(), kanit, 10)
    if (nraw.length) {
      const nb = boundsMm(nraw)
      const nw = nb.maxX - nb.minX
      const nh = nb.maxY - nb.minY
      const room = offset(shape, -BIG_NAME_INSET)
      const strip = longestStrip(room, nw / nh)
      if (strip.size > 0) {
        const k = (strip.size * 0.92) / nh
        const c = Math.cos(strip.theta)
        const s = Math.sin(strip.theta)
        const ncx = (nb.minX + nb.maxX) / 2
        const ncy = (nb.minY + nb.maxY) / 2
        const placed = transform(nraw, (x, y) => {
          const u = (x - ncx) * k
          const v = (y - ncy) * k
          return [strip.cx + u * c - v * s, strip.cy + u * s + v * c]
        })
        namePaths = clip(placed, room, ClipperLib.ClipType.ctIntersection)
        nameHeight = nh * k
      }
    }
  }

  // Loop: on top, over the top of the left-most arm (like the photo); centred otherwise.
  let anchor: number | undefined
  if (ring.side === 'top' || ring.side === 'bottom') {
    const band = ring.side === 'top' ? rect(b.minX - 1, b.maxY - 6, b.maxX + 1, b.maxY + 1) : rect(b.minX - 1, b.minY - 1, b.maxX + 1, b.minY + 6)
    const pieces = treeFromPaths(clip(shape, [band], ClipperLib.ClipType.ctIntersection)).Childs()
    if (pieces.length) {
      const leftmost = pieces
        .map((n) => ClipperLib.Clipper.GetBounds([n.Contour()]))
        .sort((x, y) => x.left - y.left)[0]
      anchor = (leftmost.left + leftmost.right) / 2 / S
    }
  }
  if (anchor === undefined) anchor = ring.side === 'left' || ring.side === 'right' ? (b.minY + b.maxY) / 2 : (b.minX + b.maxX) / 2
  const body = ClipperLib.Clipper.PolyTreeToPaths(plateOutline(shape, ring, anchor, { grow: 0, close: 0, fillHoles: false }))
  const plate = slab(body, 0, BIG_THICK)
  const top = namePaths.length ? slab(namePaths, BIG_THICK, BIG_THICK + BIG_NAME_RAISE) : new THREE.BufferGeometry()
  const model = centred(plate, namePaths.length ? top : plate.clone(), BIG_THICK + (namePaths.length ? BIG_NAME_RAISE : 0))
  if (!namePaths.length) model.text = new THREE.BufferGeometry()
  return { ...model, nameHeight }
}

// ---------------------------------------------------------------------------------------------
// Sign letters ("channel letters"): one big hollow letter per piece for an LED sign. Each piece
// is only the wall around the letter (and around its counters), open top and bottom, sized so
// every letter of the word fits a 260 × 260 mm print bed at one shared scale.

export const SIGN_BED = 260 // mm, each letter fits in this square
export const SIGN_PITCH = 280 // mm between letters in the combined file (one letter per plate)

export const SIGN_LIP = 8 // mm inner mounting lip at the bottom
const SIGN_LIP_THICK = 2.5
const SIGN_HOLE = 4 // mm screw holes in the lip
const SIGN_HOLE_SPACING = 80 // mm between screw holes along the lip
export const SIGN_FACE = 2.5 // mm face panel thickness
const SIGN_LEDGE = 2.5 // mm ledge the face rests on
const SIGN_LEDGE_THICK = 1.5
const SIGN_FACE_CLEAR = 0.3 // mm per side between face and wall

export type SignMount = 'screw' | 'glue'

export interface SignLetter {
  label: string
  /** Frame (walls + inner lip + ledge), assembled position. */
  frame: THREE.BufferGeometry
  /** Face panel, assembled position (sitting in the top of the frame). */
  face: THREE.BufferGeometry
  width: number
  length: number
}

export interface SignModel extends KeychainModel {
  letters: SignLetter[]
  /** Capital height after fitting, mm. */
  capHeight: number
  holes: number
}

/** Screw hole centres spaced along each loop of the lip's centre line. */
function holeSpots(centre: Path[]): [number, number][] {
  const spots: [number, number][] = []
  for (const loop of centre) {
    const pts = loop.map((q) => [q.X / S, q.Y / S])
    const seg = pts.map((p, i) => Math.hypot(pts[(i + 1) % pts.length][0] - p[0], pts[(i + 1) % pts.length][1] - p[1]))
    const total = seg.reduce((a, b) => a + b, 0)
    const n = total < SIGN_HOLE_SPACING * 0.6 ? (total > 25 ? 1 : 0) : Math.max(2, Math.round(total / SIGN_HOLE_SPACING))
    for (let k = 0; k < n; k++) {
      let d = ((k + 0.5) / n) * total
      for (let i = 0; i < pts.length; i++) {
        if (d <= seg[i]) {
          const t = seg[i] ? d / seg[i] : 0
          const nx = pts[(i + 1) % pts.length]
          spots.push([pts[i][0] + (nx[0] - pts[i][0]) * t, pts[i][1] + (nx[1] - pts[i][1]) * t])
          break
        }
        d -= seg[i]
      }
    }
  }
  return spots
}

export async function buildSignLetters(
  text: string,
  fontOpt: FontOption,
  heightMm: number,
  wallMm: number,
  mount: SignMount = 'screw',
): Promise<SignModel | null> {
  const chars = Array.from(text.replace(/\s+/g, ''))
  if (chars.length === 0) return null
  const REF = 100
  const clusters = await textClusters(text.replace(/\s+/g, ''), fontOpt, REF)
  if (clusters.length === 0) return null
  // Labels for the download buttons: each spacing character with the marks that follow it.
  const labels: string[] = []
  for (const ch of chars) {
    if (/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(ch) && labels.length) labels[labels.length - 1] += ch
    else labels.push(ch)
  }

  const shapes = clusters.map((c) => union(c))
  const boxes = shapes.map((sh) => boundsMm(sh))
  const maxW = Math.max(...boxes.map((b) => b.maxX - b.minX))
  const maxH = Math.max(...boxes.map((b) => b.maxY - b.minY))
  const k = Math.min(SIGN_BED / maxW, SIGN_BED / maxH)
  const H = heightMm
  const faceBottom = H - SIGN_FACE

  const letters: SignLetter[] = []
  let holeCount = 0
  shapes.forEach((shape, i) => {
    const b = boxes[i]
    const cx = (b.minX + b.maxX) / 2
    // Same baseline for every letter (they read as a word in the preview), each in its own slot.
    const L = scaleAbout(shape, k, cx, 0).map((p) => p.map((q) => ({ X: q.X + Math.round(i * SIGN_PITCH * S), Y: q.Y })))
    const clean = (paths: Path[]) => offset(offset(paths, -0.3), 0.3) // drop slivers too thin to print
    const inside = offset(L, -wallMm) // the hollow inside the walls
    const wall = clean(clip(L, inside, ClipperLib.ClipType.ctDifference))
    if (wall.length === 0) return
    const intoWall = offset(L, -(wallMm - 0.5)) // inner bands reach 0.5 mm into the wall so they fuse

    // Bottom lip, inside the frame (hidden), with screw holes along its middle.
    let lip = clean(clip(intoWall, offset(L, -(wallMm + SIGN_LIP)), ClipperLib.ClipType.ctDifference))
    if (mount === 'screw' && lip.length) {
      const spots = holeSpots(offset(L, -(wallMm + SIGN_LIP / 2)))
      holeCount += spots.length
      if (spots.length) lip = clip(lip, spots.map(([x, y]) => circle(x, y, SIGN_HOLE / 2, 32)), ClipperLib.ClipType.ctDifference)
    }

    // Ledge for the face, with a 45° chamfer underneath (printable upright without supports).
    const parts = [slab(wall, 0, H)]
    if (lip.length) parts.push(slab(lip, 0, SIGN_LIP_THICK))
    const ledgeTop = faceBottom
    const ledge = clean(clip(intoWall, offset(L, -(wallMm + SIGN_LEDGE)), ClipperLib.ClipType.ctDifference))
    if (ledge.length) parts.push(slab(ledge, ledgeTop - SIGN_LEDGE_THICK, ledgeTop))
    const steps = 5
    for (let s2 = 1; s2 < steps; s2++) {
      const w = SIGN_LEDGE * (1 - s2 / steps)
      const band = clean(clip(intoWall, offset(L, -(wallMm + w)), ClipperLib.ClipType.ctDifference))
      const z1 = ledgeTop - SIGN_LEDGE_THICK - (s2 - 1) * (SIGN_LEDGE / steps)
      if (band.length) parts.push(slab(band, z1 - SIGN_LEDGE / steps, z1))
    }
    const frame = mergeGeometries(parts)!

    // Face panel: the hollow's shape minus a small clearance, flush with the top of the frame.
    const faceOutline = clean(offset(L, -(wallMm + SIGN_FACE_CLEAR)))
    const face = faceOutline.length ? slab(faceOutline, faceBottom, H) : new THREE.BufferGeometry()

    const wb = boundsMm(wall)
    letters.push({ label: labels[i] ?? '?', frame, face, width: wb.maxX - wb.minX, length: wb.maxY - wb.minY })
  })
  if (letters.length === 0) return null

  const frames = letters.length === 1 ? letters[0].frame.clone() : mergeGeometries(letters.map((l) => l.frame))!
  const faces = letters.length === 1 ? letters[0].face.clone() : mergeGeometries(letters.map((l) => l.face).filter((g) => g.getAttribute('position')))!
  frames.computeBoundingBox()
  const bb = frames.boundingBox!
  // Centre the whole word for the preview; the per-letter copies move the same way.
  const dx = -(bb.min.x + bb.max.x) / 2
  const dy = -(bb.min.y + bb.max.y) / 2
  for (const g of [frames, faces, ...letters.flatMap((l) => [l.frame, l.face])]) if (g.getAttribute('position')) g.translate(dx, dy, 0)
  return {
    plate: frames,
    text: faces,
    width: bb.max.x - bb.min.x,
    length: bb.max.y - bb.min.y,
    height: H,
    letters,
    capHeight: REF * k,
    holes: holeCount,
  }
}

// ---------------------------------------------------------------------------------------------
// House-number sign: a 200 × 80 mm plate with the number centred and a border line, both raised
// in the second colour. 'flat': plain plate. 'stand': the bottom edge is bevelled 15° so the
// plate leans back when it sits in a separate desk base with a matching slot.

export const HSIGN_LENGTH = 200
/** Lengths offered (mm); the longer one gives the text room beside a logo. */
export const HSIGN_LENGTHS = [200, 230]
export const HSIGN_HEIGHT = 80
export const HSIGN_THICK = 5
export const HSIGN_RAISE = 1.2
export const HSIGN_TILT = 15 // degrees
const HSIGN_RADIUS = 6
const HSIGN_BORDER_INSET = 4 // edge → border line
const HSIGN_BORDER = 2 // border line width
const HSIGN_PAD = 5 // border line → text
const HSIGN_TEXT_MAX = 0.8 // text height as a share of the space inside the border
export const HSIGN_MAX_LINES = 2
const HSIGN_LINE_GAP = 0.3 // between lines, share of the first line's height
const HSIGN_LINE2 = 0.72 // second line size, share of the first
const HSIGN_LINE2_MIN = 0.5 // a long second line shrinks alone down to this, then both lines shrink
const HSIGN_FIT = 0.3 // slot clearance per side
const HSIGN_BASE_DEPTH = 40
const HSIGN_BASE_HEIGHT = 12
const HSIGN_BASE_FLOOR = 4
const HSIGN_BASE_CHAMFER = 3
const HSIGN_SLOT_FRONT = -6 // slot front edge at the floor, mm from the base centre (front is −depth/2)

export type HouseSignStyle = 'flat' | 'stand'

export interface HouseSignModel extends KeychainModel {
  /** Print-ready plate (back on the bed) and raised design. */
  print: {
    plate: THREE.BufferGeometry
    design: THREE.BufferGeometry
    /** Plate + design in one file. */
    sign: THREE.BufferGeometry
    /** Stand style: sign and base side by side on one plate. */
    all?: THREE.BufferGeometry
  }
  /** Desk base (stand style), print-ready. */
  base?: THREE.BufferGeometry
  textHeight: number
  /** Plate height hidden in the base slot (stand style), mm along the plate. */
  hidden: number
}

/** Profile (u, v) extruded along X: u → Y, v → Z. */
function prismX(profile: [number, number][], x0: number, x1: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(profile.map(([u, v]) => new THREE.Vector2(u, v)))
  const g = new THREE.ExtrudeGeometry(shape, { depth: x1 - x0, bevelEnabled: false })
  // (u, v, w) → (w + x0, u, v)
  g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, x0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1))
  return g
}

export type HouseSignLogoPlace = 'left' | 'right' | 'corner'

export interface HouseSignLogo {
  /** Traced logo outlines (any scale). */
  paths: Path[]
  place: HouseSignLogoPlace
}

const HSIGN_LOGO_GAP = 5 // mm between the logo and the text
const HSIGN_LOGO_SIDE_W = 0.38 // 'left' / 'right': logo at most this share of the width inside the border
const HSIGN_LOGO_CORNER_H = 0.45 // 'corner': logo at most this share of the height inside the border
const HSIGN_LOGO_CORNER_W = 0.3

export async function buildHouseSign(
  text: string,
  fontOpt: FontOption,
  style: HouseSignStyle,
  logo?: HouseSignLogo,
  length: number = HSIGN_LENGTH,
): Promise<HouseSignModel | null> {
  const L = length
  const H = HSIGN_HEIGHT
  const T = HSIGN_THICK
  const tan = Math.tan((HSIGN_TILT * Math.PI) / 180)
  const r = HSIGN_RADIUS
  const bottom = -H / 2

  // Plate outline (rounded; square bottom corners when it stands in a base).
  const rounded = offset([rect(-L / 2 + r, -H / 2 + r, L / 2 - r, H / 2 - r)], r)
  const outline = style === 'stand' ? union([...rounded, rect(-L / 2, bottom, L / 2, 0)]) : rounded

  // Hidden in the slot: floor → base top, measured along the plate.
  const slotDepth = HSIGN_BASE_HEIGHT - HSIGN_BASE_FLOOR
  const hidden = style === 'stand' ? slotDepth / Math.cos((HSIGN_TILT * Math.PI) / 180) : 0
  const faceBottom = bottom + hidden

  // Border line round the visible face.
  const bi = HSIGN_BORDER_INSET
  const outerB = offset([rect(-L / 2 + bi + r, faceBottom + bi + r, L / 2 - bi - r, H / 2 - bi - r)], r)
  const innerB = offset(outerB, -HSIGN_BORDER)
  const border = clip(outerB, innerB, ClipperLib.ClipType.ctDifference)

  // Room inside the border; a logo takes its part and the text gets the rest.
  const ib = boundsMm(offset(innerB, -HSIGN_PAD))
  const area = { ...ib }
  let logoPaths: Path[] = []
  if (logo && logo.paths.length) {
    const lb = boundsMm(logo.paths)
    const lw = lb.maxX - lb.minX
    const lh = lb.maxY - lb.minY
    const iw = ib.maxX - ib.minX
    const ih = ib.maxY - ib.minY
    const corner = logo.place === 'corner'
    const k = Math.min(((corner ? HSIGN_LOGO_CORNER_W : HSIGN_LOGO_SIDE_W) * iw) / lw, ((corner ? HSIGN_LOGO_CORNER_H : 1) * ih) / lh)
    const w = lw * k
    const h = lh * k
    const x0 = logo.place === 'right' ? ib.maxX - w : ib.minX
    const y0 = corner ? ib.maxY - h : (ib.minY + ib.maxY) / 2 - h / 2
    logoPaths = union(transform(logo.paths, (x, y) => [x0 + (x - lb.minX) * k, y0 + (y - lb.minY) * k]))
    if (logo.place === 'left') area.minX = ib.minX + w + HSIGN_LOGO_GAP
    else if (logo.place === 'right') area.maxX = ib.maxX - w - HSIGN_LOGO_GAP
    else area.maxY = ib.maxY - h - HSIGN_LOGO_GAP
  }

  // Text (1–2 lines), as large as fits in its area, each line centred.
  let words: Path[] = []
  let textHeight = 0
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, HSIGN_MAX_LINES)
  const outs = (await Promise.all(lines.map((l) => textOutline(l, fontOpt, 10)))).filter((o) => o.length)
  if (outs.length) {
    const bs = outs.map(boundsMm)
    const aw = area.maxX - area.minX
    const ah = (area.maxY - area.minY) * HSIGN_TEXT_MAX
    // Line sizes relative to the first: the second line is smaller (a title under a name), and a
    // long second line shrinks on its own, down to HSIGN_LINE2_MIN, before the first one does.
    const rel: number[] = bs.map((_, i) => (i === 0 ? 1 : HSIGN_LINE2))
    const fit = () => {
      const h = bs.reduce((sum, b, i) => sum + (b.maxY - b.minY) * rel[i], 0) + (bs.length - 1) * (bs[0].maxY - bs[0].minY) * HSIGN_LINE_GAP
      const w = Math.max(...bs.map((b, i) => (b.maxX - b.minX) * rel[i]))
      return Math.min(ah / h, aw / w)
    }
    let k = fit()
    for (let pass = 0; pass < 3 && bs.length > 1; pass++) {
      const b = bs[1]
      const room = aw / ((b.maxX - b.minX) * k) // largest rel that fits the width
      rel[1] = Math.max(HSIGN_LINE2_MIN, Math.min(HSIGN_LINE2, room))
      k = fit()
    }
    const gap = (bs[0].maxY - bs[0].minY) * HSIGN_LINE_GAP * k
    const heights = bs.map((b, i) => (b.maxY - b.minY) * rel[i] * k)
    const total = heights.reduce((x, y) => x + y, 0) + gap * (bs.length - 1)
    const cx = (area.minX + area.maxX) / 2
    let top = (area.minY + area.maxY) / 2 + total / 2
    words = []
    outs.forEach((o, i) => {
      const b = bs[i]
      const kk = rel[i] * k
      const t = top
      words.push(...transform(o, (x, yy) => [cx + (x - (b.minX + b.maxX) / 2) * kk, t - (b.maxY - yy) * kk]))
      top -= heights[i] + gap
    })
    textHeight = heights[0]
  }

  // Plate, lying on its back (front = +Z). Stand style: bevel the bottom edge so it sits flat
  // in the base when leaning back.
  const plate = slab(outline, 0, T)
  if (style === 'stand') {
    const pos = plate.getAttribute('position')
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i) - bottom) < 1e-4) pos.setY(i, bottom + (T - pos.getZ(i)) * tan)
    pos.needsUpdate = true
    plate.computeVertexNormals()
  }
  const design = slab(union([...border, ...logoPaths, ...words]), T, T + HSIGN_RAISE)

  // Base: a bar with a slot leaning back by the tilt, through its length.
  let base: THREE.BufferGeometry | undefined
  if (style === 'stand') {
    const D = HSIGN_BASE_DEPTH
    const BH = HSIGN_BASE_HEIGHT
    const F = HSIGN_BASE_FLOOR
    const c = HSIGN_BASE_CHAMFER
    const w = (T + 2 * HSIGN_FIT) / Math.cos((HSIGN_TILT * Math.PI) / 180) // slot width, horizontal
    const s0 = HSIGN_SLOT_FRONT
    const lean = (BH - F) * tan
    const profile: [number, number][] = [
      [-D / 2, 0],
      [D / 2, 0],
      [D / 2, BH - c],
      [D / 2 - c, BH],
      [s0 + w + lean, BH],
      [s0 + w, F],
      [s0, F],
      [s0 + lean, BH],
      [-D / 2 + c, BH],
      [-D / 2, BH - c],
    ]
    base = prismX(profile, -L / 2, L / 2)
  }

  // Preview: flat lies as printed; stand is shown leaning in its base.
  let view = { plate, text: design }
  let all: THREE.BufferGeometry | undefined
  if (base) {
    const upright = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1) // (x, y, z) → (x, −z, y)
    const pose = new THREE.Matrix4().makeRotationX((-HSIGN_TILT * Math.PI) / 180).multiply(upright)
    const corner = new THREE.Vector3(0, bottom, T).applyMatrix4(pose) // bevel's front edge
    pose.premultiply(new THREE.Matrix4().makeTranslation(-corner.x, HSIGN_SLOT_FRONT + HSIGN_FIT - corner.y, HSIGN_BASE_FLOOR - corner.z))
    view = { plate: mergeGeometries([plate.clone().applyMatrix4(pose), base])!, text: design.clone().applyMatrix4(pose) }
    const basePlaced = base.clone().translate(0, -(H / 2 + 8 + HSIGN_BASE_DEPTH / 2), 0)
    all = mergeGeometries([plate, design, basePlaced])!
    basePlaced.dispose()
  }
  view.plate.computeBoundingBox()
  const vb = view.plate.boundingBox!
  view.text.computeBoundingBox()
  return {
    plate: view.plate,
    text: view.text,
    width: vb.max.x - vb.min.x,
    length: vb.max.y - vb.min.y,
    height: Math.max(vb.max.z, view.text.boundingBox!.max.z) - vb.min.z,
    print: { plate, design, sign: mergeGeometries([plate, design])!, all },
    base,
    textHeight,
    hidden,
  }
}

// ---------------------------------------------------------------------------------------------
// Licence-plate keychain (Thai style): a small plate with a border line, the plate text raised
// in the second colour and a keyring hole in the top-left corner.
// No province on purpose (too small to print well, and it should not look like a real plate).
// Motorbike (30 × 30): two lines — prefix + category, number.
// Car (50 × 25): one line — prefix + category and number; a longer word or name goes on its own line.
// The top line may be any text (lucky words, names), not only a real category.

export type PlateKind = 'car' | 'moto'

export const PLATE_SIZE: Record<PlateKind, { w: number; h: number }> = {
  car: { w: 50, h: 25 },
  moto: { w: 30, h: 30 },
}
export const PLATE_THICK = 2.4
const PLATE_RAISE = 1
const PLATE_RADIUS = 2.5
const PLATE_BORDER_INSET = 1.2
const PLATE_BORDER = 0.8
const PLATE_PAD = 1.2 // border → text
const PLATE_HOLE_D = 3
const PLATE_HOLE_AT = 3.6 // hole centre from the top and left edges
const PLATE_LINE_GAP = 0.12 // gap between lines, share of the tallest line

export interface PlateModel extends KeychainModel {
  /** Plate + raised text and border in one print-ready file. */
  sign: THREE.BufferGeometry
}

export async function buildLicensePlate(
  kind: PlateKind,
  head: string,
  number: string,
  fontOpt: FontOption,
): Promise<PlateModel | null> {
  const { w: W, h: H } = PLATE_SIZE[kind]
  const r = PLATE_RADIUS
  const outline = offset([rect(-W / 2 + r, -H / 2 + r, W / 2 - r, H / 2 - r)], r)
  const holeX = -W / 2 + PLATE_HOLE_AT
  const holeY = H / 2 - PLATE_HOLE_AT
  const hole = circle(holeX, holeY, PLATE_HOLE_D / 2, 48)
  const body = clip(outline, [hole], ClipperLib.ClipType.ctDifference)

  // Border line, kept clear of the hole.
  const bi = PLATE_BORDER_INSET
  const br = Math.max(0.5, r - bi)
  const outerB = offset([rect(-W / 2 + bi + br, -H / 2 + bi + br, W / 2 - bi - br, H / 2 - bi - br)], br)
  const innerB = offset(outerB, -PLATE_BORDER)
  const holeKeep = offset([hole], PLATE_BORDER)
  const border = clip(clip(outerB, innerB, ClipperLib.ClipType.ctDifference), holeKeep, ClipperLib.ClipType.ctDifference)

  // Text lines with their share of the height (relative sizes like the real plate).
  const lines: { text: string; size: number }[] =
    kind === 'moto'
      ? [
          { text: head.trim(), size: 1 },
          { text: number.trim(), size: 1 },
        ]
      : Array.from(head.trim()).length > 4 // words and names get their own line
        ? [
            { text: head.trim(), size: 1 },
            { text: number.trim(), size: 1 },
          ]
        : [{ text: [head.trim(), number.trim()].filter(Boolean).join(' '), size: 1 }]
  const area = boundsMm(offset(innerB, -PLATE_PAD))
  const areaW = area.maxX - area.minX
  // The top line keeps clear of the hole on both sides so it stays centred.
  const holeClear = holeX + PLATE_HOLE_D / 2 + 0.8 - area.minX
  const topW = areaW - 2 * Math.max(0, holeClear)

  const shaped = await Promise.all(lines.map(async (l) => (l.text ? await textOutline(l.text, fontOpt, 10) : [])))
  const used = lines.map((l, i) => ({ ...l, paths: shaped[i] })).filter((l) => l.paths.length)
  let words: Path[] = []
  if (used.length) {
    const areaH = area.maxY - area.minY
    const total = used.reduce((s, l) => s + l.size, 0)
    const unit = areaH / (total * (1 + PLATE_LINE_GAP))
    // Scale each line to its height share, narrower when it is too wide.
    const placed = used.map((l, i) => {
      const b = boundsMm(l.paths)
      const maxW = i === 0 ? topW : areaW // the top line keeps clear of the hole
      const k = Math.min((unit * l.size) / (b.maxY - b.minY), maxW / (b.maxX - b.minX))
      return { l, b, k, h: (b.maxY - b.minY) * k }
    })
    const gap = unit * PLATE_LINE_GAP * 1.4
    const stackH = placed.reduce((s, p) => s + p.h, 0) + gap * (placed.length - 1)
    let y = (area.minY + area.maxY) / 2 + stackH / 2
    for (const p of placed) {
      const { b, k } = p
      const cx = (b.minX + b.maxX) / 2
      const top = y
      words.push(...transform(p.l.paths, (x, yy) => [(x - cx) * k, top - (b.maxY - yy) * k]))
      y -= p.h + gap
    }
    words = union(words)
  }

  const plate = slab(body, 0, PLATE_THICK)
  const design = slab(union([...border, ...words]), PLATE_THICK, PLATE_THICK + PLATE_RAISE)
  return {
    plate,
    text: design,
    width: W,
    length: H,
    height: PLATE_THICK + PLATE_RAISE,
    sign: mergeGeometries([plate, design])!,
  }
}

// ---------------------------------------------------------------------------------------------
// Name tag: a car-plate sized tag (55 × 25) with a choice of edge shapes, a border line that
// follows the edge, one line of name (emoji allowed) and a keyring hole on the left.

export type TagShape = 'rounded' | 'wave' | 'scallop' | 'stamp' | 'ticket' | 'capsule'
export const TAG_SHAPES: TagShape[] = ['rounded', 'wave', 'scallop', 'stamp', 'ticket', 'capsule']
export const TAG_W = 55
export const TAG_H = 25
const TAG_WAVE = 0.9 // mm wave amplitude
const TAG_SCALLOP = 1.1 // mm scallop depth
const TAG_STAMP_BITE = 0.8 // mm radius of the stamp perforations
const TAG_TICKET_NOTCH = 3 // mm radius of the ticket side notches

/** Points every `step` mm around a rounded rectangle, with outward normals and arc length. */
function roundedRectRing(w: number, h: number, r: number, step = 0.2) {
  const segs: { len: number; at: (t: number) => [number, number, number, number] }[] = []
  const x0 = -w / 2 + r
  const x1 = w / 2 - r
  const y0 = -h / 2 + r
  const y1 = h / 2 - r
  const line = (ax: number, ay: number, bx: number, by: number, nx: number, ny: number) =>
    segs.push({ len: Math.hypot(bx - ax, by - ay), at: (t) => [ax + (bx - ax) * t, ay + (by - ay) * t, nx, ny] })
  const arc = (cx: number, cy: number, a0: number) =>
    segs.push({
      len: (Math.PI / 2) * r,
      at: (t) => {
        const a = a0 + (t * Math.PI) / 2
        return [cx + Math.cos(a) * r, cy + Math.sin(a) * r, Math.cos(a), Math.sin(a)]
      },
    })
  line(x0, -h / 2, x1, -h / 2, 0, -1)
  arc(x1, y0, -Math.PI / 2)
  line(w / 2, y0, w / 2, y1, 1, 0)
  arc(x1, y1, 0)
  line(x1, h / 2, x0, h / 2, 0, 1)
  arc(x0, y1, Math.PI / 2)
  line(-w / 2, y1, -w / 2, y0, -1, 0)
  arc(x0, y0, Math.PI)
  const total = segs.reduce((a, g) => a + g.len, 0)
  const pts: { x: number; y: number; nx: number; ny: number; s: number }[] = []
  let s0 = 0
  for (const g of segs) {
    const n = Math.max(1, Math.ceil(g.len / step))
    for (let i = 0; i < n; i++) {
      const [x, y, nx, ny] = g.at(i / n)
      pts.push({ x, y, nx, ny, s: s0 + (g.len * i) / n })
    }
    s0 += g.len
  }
  return { pts, total }
}

/** Rounded rectangle pushed in and out along its normals by d(arc length, total length). */
function displacedRing(w: number, h: number, r: number, d: (s: number, total: number) => number): Path {
  const { pts, total } = roundedRectRing(w, h, r)
  return pts.map((p) => {
    const k = d(p.s, total)
    return { X: Math.round((p.x + p.nx * k) * S), Y: Math.round((p.y + p.ny * k) * S) }
  })
}

/** Outline of the tag, the shape the border follows, and where the keyring hole goes. */
function tagOutline(shape: TagShape, W: number, H: number): { outline: Path[]; borderBase: Path[]; hole: [number, number] } {
  const corner: [number, number] = [-W / 2 + 3.8, H / 2 - 3.8]
  switch (shape) {
    case 'wave': {
      const A = TAG_WAVE
      const o = [displacedRing(W - 2 * A, H - 2 * A, 3, (s, L) => A * Math.sin((2 * Math.PI * s) / (L / Math.round(L / 7))))]
      return { outline: o, borderBase: o, hole: [corner[0] + 0.4, corner[1] - 0.4] }
    }
    case 'scallop': {
      const A = TAG_SCALLOP
      const o = [displacedRing(W - 2 * A, H - 2 * A, 3, (s, L) => A * Math.abs(Math.sin((Math.PI * s) / (L / Math.round(L / 4.5)))))]
      return { outline: o, borderBase: o, hole: [corner[0] + 0.6, corner[1] - 0.6] }
    }
    case 'stamp': {
      const base = offset([rect(-W / 2 + 1, -H / 2 + 1, W / 2 - 1, H / 2 - 1)], 1)
      const { pts, total } = roundedRectRing(W, H, 1, 0.05)
      const n = Math.round(total / 2.6)
      const bites: Path[] = []
      for (let i = 0; i < n; i++) {
        const target = (total * i) / n
        const p = pts.reduce((a, b) => (Math.abs(b.s - target) < Math.abs(a.s - target) ? b : a))
        bites.push(circle(p.x, p.y, TAG_STAMP_BITE, 24))
      }
      return { outline: clip(base, bites, ClipperLib.ClipType.ctDifference), borderBase: offset(base, -0.9), hole: [corner[0] + 0.6, corner[1] - 0.6] }
    }
    case 'ticket': {
      const base = offset([rect(-W / 2 + 1.5, -H / 2 + 1.5, W / 2 - 1.5, H / 2 - 1.5)], 1.5)
      const R = TAG_TICKET_NOTCH
      const o = clip(base, [circle(-W / 2, 0, R, 48), circle(W / 2, 0, R, 48)], ClipperLib.ClipType.ctDifference)
      return { outline: o, borderBase: o, hole: corner }
    }
    case 'capsule': {
      const r = H / 2
      const o = offset([rect(-W / 2 + r, 0, W / 2 - r, 0.001)], r)
      return { outline: o, borderBase: o, hole: [-W / 2 + 4.6, 0] }
    }
    default: {
      const o = offset([rect(-W / 2 + 3, -H / 2 + 3, W / 2 - 3, H / 2 - 3)], 3)
      return { outline: o, borderBase: o, hole: corner }
    }
  }
}

export type TagLogoPlace = 'left' | 'right'
export interface TagLogo {
  /** Traced logo outlines (any scale). */
  paths: Path[]
  place: TagLogoPlace
}
export const TAG_MAX_W = 65 // mm: a logo makes the tag longer, up to this
const TAG_LOGO_GAP = 2.5 // mm between the logo and the name
const TAG_LOGO_H = 0.9 // logo height, share of the room inside the border
const TAG_TEXT_MIN_W = 34 // mm the name keeps when a logo is added (so it does not get small)

export interface NameTagModel extends PlateModel {
  /** Tag length (mm): 55 without a logo, longer with one. */
  tagWidth: number
}

export const TAG_EMOJI_SHARE = 0.15 // width share each emoji keeps, however long the name is
const TAG_EMOJI_MIN = 6 // mm: smaller emoji lose their details in print
const TAG_EMOJI_MAX_H = 0.65 // emoji height limit, share of the room inside the border
const TAG_EMOJI_TOTAL = 0.5 // all emoji together take at most half the line
const TAG_TEXT_H = 0.72 // text height limit, share of the room inside the border

/**
 * One line of name with emoji. Emoji do not scale with the text: each keeps its own share of the
 * width (at least TAG_EMOJI_MIN mm), and the text pieces share what is left, so a long name makes
 * the letters smaller but never the emoji.
 */
async function layoutTagLine(name: string, fontOpt: FontOption, x0: number, x1: number, my: number, areaH: number, share: number): Promise<Path[]> {
  const segs: { emoji: boolean; s: string }[] = []
  for (const ch of Array.from(cleanEmoji(name).trim())) {
    const emoji = isEmoji(ch)
    const last = segs[segs.length - 1]
    if (emoji || !last || last.emoji) segs.push({ emoji, s: ch })
    else last.s += ch
  }
  const pieces = (
    await Promise.all(
      segs.map(async (g) => {
        const text = g.emoji ? g.s : g.s.trim()
        const paths = text ? await textOutline(text, fontOpt, 10) : []
        return paths.length ? { emoji: g.emoji, paths, b: boundsMm(paths) } : null
      }),
    )
  ).filter((p): p is { emoji: boolean; paths: Path[]; b: ReturnType<typeof boundsMm> } => p !== null)
  if (!pieces.length) return []

  const areaW = x1 - x0
  const nE = pieces.filter((p) => p.emoji).length
  const texts = pieces.filter((p) => !p.emoji)
  const gap = 1.2 // mm between an emoji and the text next to it
  const gaps = gap * (pieces.length - 1)
  // Emoji size: its width share (bounded so a few emoji never crowd out the name).
  let E = Math.min(areaH * TAG_EMOJI_MAX_H, Math.max(TAG_EMOJI_MIN, areaW * share))
  if (texts.length) E = Math.min(E, (areaW * TAG_EMOJI_TOTAL) / Math.max(1, nE))
  else E = Math.min(areaH * TAG_EMOJI_MAX_H, (areaW - gaps) / Math.max(1, nE))
  const emojiScale = (p: (typeof pieces)[number]) => E / Math.max(p.b.maxX - p.b.minX, p.b.maxY - p.b.minY)
  const emojiW = pieces.filter((p) => p.emoji).reduce((a, p) => a + (p.b.maxX - p.b.minX) * emojiScale(p), 0)

  // One scale for every text piece (same letter size), fitted to the width left and the height.
  const tMinY = Math.min(...texts.map((p) => p.b.minY))
  const tMaxY = Math.max(...texts.map((p) => p.b.maxY))
  const textW = texts.reduce((a, p) => a + p.b.maxX - p.b.minX, 0)
  const k = texts.length ? Math.min((areaH * TAG_TEXT_H) / (tMaxY - tMinY), Math.max(0, areaW - emojiW - gaps) / textW) : 0
  const total = emojiW + textW * k + gaps
  let x = (x0 + x1) / 2 - total / 2
  const out: Path[] = []
  for (const p of pieces) {
    if (p.emoji) {
      const e = emojiScale(p)
      const cy = (p.b.minY + p.b.maxY) / 2
      out.push(...transform(p.paths, (px, py) => [x + (px - p.b.minX) * e, my + (py - cy) * e]))
      x += (p.b.maxX - p.b.minX) * e + gap
    } else {
      // Text pieces share a baseline: centre their common height, not each piece's own.
      const cy = (tMinY + tMaxY) / 2
      out.push(...transform(p.paths, (px, py) => [x + (px - p.b.minX) * k, my + (py - cy) * k]))
      x += (p.b.maxX - p.b.minX) * k + gap
    }
  }
  return union(out)
}

export async function buildNameTag(
  name: string,
  shape: TagShape,
  fontOpt: FontOption,
  border = true,
  logo?: TagLogo,
  emojiShare = TAG_EMOJI_SHARE,
): Promise<NameTagModel | null> {
  const H = TAG_H
  // Room inside the border/padding, measured on the 55 mm tag (the same for every length).
  const inset = PLATE_BORDER_INSET + (border ? PLATE_BORDER : 0) + PLATE_PAD + (shape === 'wave' ? TAG_WAVE : shape === 'scallop' ? TAG_SCALLOP : 0.9)
  const roomH = H - 2 * inset
  // A logo is as tall as the room allows; the tag grows so the name keeps its width.
  let logoW = 0
  let lb: ReturnType<typeof boundsMm> | null = null
  let W = TAG_W
  if (logo && logo.paths.length) {
    lb = boundsMm(logo.paths)
    const aspect = (lb.maxX - lb.minX) / (lb.maxY - lb.minY)
    logoW = roomH * TAG_LOGO_H * aspect
    const holeRoom = 3.8 + PLATE_HOLE_D / 2 + 0.8 // tag edge → right of the hole
    const need = holeRoom + logoW + TAG_LOGO_GAP + TAG_TEXT_MIN_W + inset
    W = Math.min(TAG_MAX_W, Math.max(TAG_W + 5, need))
    logoW = Math.min(logoW, W - holeRoom - TAG_LOGO_GAP - TAG_TEXT_MIN_W - inset) // very wide logos shrink
  }
  const { outline, borderBase, hole: [hx, hy] } = tagOutline(shape, W, H)
  const hole = circle(hx, hy, PLATE_HOLE_D / 2, 48)
  const body = clip(outline, [hole], ClipperLib.ClipType.ctDifference)

  const outerB = offset(borderBase, -PLATE_BORDER_INSET)
  const innerB = offset(outerB, -PLATE_BORDER)
  const holeKeep = offset([hole], PLATE_BORDER)
  const borderLine = border
    ? clip(clip(outerB, innerB, ClipperLib.ClipType.ctDifference), holeKeep, ClipperLib.ClipType.ctDifference)
    : []

  // Bounds reach the wave crests; the troughs are further in, so wavy edges keep extra room.
  const crest = shape === 'wave' ? 2 * TAG_WAVE : shape === 'scallop' ? TAG_SCALLOP : 0
  const raw = boundsMm(offset(border ? innerB : outerB, -PLATE_PAD))
  const area = { minX: raw.minX + crest, maxX: raw.maxX - crest, minY: raw.minY + crest, maxY: raw.maxY - crest }
  const holeRight = hx + PLATE_HOLE_D / 2 + 0.8
  const areaH = area.maxY - area.minY
  const my = (area.minY + area.maxY) / 2
  // Without a logo the name keeps clear of the hole on both sides so it stays centred.
  let x0 = Math.max(area.minX, holeRight)
  let x1 = area.maxX - Math.max(0, holeRight - area.minX)
  let logoPaths: Path[] = []
  if (lb && logo && logoW > 0) {
    const k = logoW / (lb.maxX - lb.minX)
    const lh = (lb.maxY - lb.minY) * k
    const lx = logo.place === 'left' ? holeRight : area.maxX - logoW
    const box = lb
    logoPaths = union(transform(logo.paths, (x, y) => [lx + (x - box.minX) * k, my - lh / 2 + (y - box.minY) * k]))
    if (logo.place === 'left') {
      x0 = holeRight + logoW + TAG_LOGO_GAP
      x1 = area.maxX
    } else {
      x0 = holeRight
      x1 = area.maxX - logoW - TAG_LOGO_GAP
    }
  }
  const words = await layoutTagLine(name, fontOpt, x0, x1, my, areaH, emojiShare)

  const plate = slab(body, 0, PLATE_THICK)
  const top = union([...borderLine, ...logoPaths, ...words])
  if (!top.length) return null
  const design = slab(top, PLATE_THICK, PLATE_THICK + PLATE_RAISE)
  return {
    plate,
    text: design,
    width: W,
    length: H,
    height: PLATE_THICK + PLATE_RAISE,
    sign: mergeGeometries([plate, design])!,
    tagWidth: W,
  }
}

/** SVG path (mm, y down) of a tag shape with its hole, for the shape picker buttons. */
export function tagShapeSvg(shape: TagShape): string {
  const { outline, hole } = tagOutline(shape, TAG_W, TAG_H)
  const paths = [...outline, circle(hole[0], hole[1], PLATE_HOLE_D / 2, 24)]
  return paths
    .map((p) => 'M' + p.map((q) => `${(q.X / S).toFixed(2)},${(-q.Y / S).toFixed(2)}`).join('L') + 'Z')
    .join('')
}

// ---------------------------------------------------------------------------------------------
// Perpetual desk calendar (23 × 18 cm): header text + logo, a month panel (1–12) and a date
// panel (1–31) of raised round buttons with the number on top, and two loose rings (printed
// apart) that sit over today's month and date. Flat, or standing in a desk base like the name
// sign (bottom bevelled to the tilt; the plate grows by the part hidden in the slot).
// Layout follows the reference drawing, measured in mm from the top-left corner.

export type CalendarLang = 'th' | 'en'
export type CalendarStyle = 'flat' | 'stand'
export const CAL_W = 230
export const CAL_H = 180
export const CAL_THICK = 4
export const CAL_BUTTON = 2 // mm the buttons stand above the plate
export const CAL_INK = 0.6 // mm the numbers stand on the buttons
const CAL_RADIUS = 10
const CAL_PANEL_LINE = 1 // panel outline width
const CAL_RING_FIT = 0.5 // ring inner clearance (radius)
const CAL_RING_WALL = 1.6
const CAL_RING_H = 3
const CAL_TILT = 15
const CAL_FIT = 0.3
const CAL_BASE_DEPTH = 64
const CAL_BASE_HEIGHT = 15
const CAL_BASE_FLOOR = 4
const CAL_BASE_CHAMFER = 3
const CAL_SLOT_FRONT = -22 // slot front at the floor, from the base centre (front is −depth/2)

const CAL_MONTHS: Record<CalendarLang, string[]> = {
  th: ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'],
  en: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'],
}
export const CAL_LABELS: Record<CalendarLang, { month: string; date: string; header: string }> = {
  th: { month: 'เดือน', date: 'วันที่', header: 'สวัสดีปีใหม่' },
  en: { month: 'MONTH', date: 'DATE', header: 'HAPPY NEW YEAR' },
}

interface CalButton {
  x: number
  y: number
  r: number
  label: string
}

/** Button centres (mm, from the top-left corner) as in the drawing. */
function calendarButtons(lang: CalendarLang, monthNames: boolean): { months: CalButton[]; dates: CalButton[] } {
  const months: CalButton[] = []
  for (let i = 0; i < 12; i++)
    months.push({ x: 32.5 + 33 * (i % 6), y: i < 6 ? 44 : 63.6, r: 8.5, label: monthNames ? CAL_MONTHS[lang][i] : String(i + 1) })
  const dates: CalButton[] = []
  for (let d = 1; d <= 31; d++) {
    const i = d - 1
    const row = Math.floor(i / 8)
    const x = row < 3 ? 24 + 26 * (i % 8) : 37 + 26 * (i - 24)
    dates.push({ x, y: 104 + 19.6 * row, r: 7.5, label: String(d) })
  }
  return { months, dates }
}

export interface CalendarOptions {
  lang: CalendarLang
  header: string
  monthNames: boolean
  style: CalendarStyle
  logo?: Path[]
  /** Month (1–12) and date (1–31) the rings sit on in the preview. */
  today: { month: number; date: number }
}

export interface CalendarModel extends KeychainModel {
  print: {
    /** Everything on the plate in one file (colour change by height). */
    all: THREE.BufferGeometry
    plate: THREE.BufferGeometry
    buttons: THREE.BufferGeometry
    ink: THREE.BufferGeometry
    /** The two loose rings (month and date), side by side. */
    rings: THREE.BufferGeometry
    base?: THREE.BufferGeometry
  }
  /** Plate height hidden in the base slot (stand style). */
  hidden: number
  plateHeight: number
}

export async function buildCalendar(o: CalendarOptions, fontOpt: FontOption): Promise<CalendarModel> {
  const W = CAL_W
  const T = CAL_THICK
  const stand = o.style === 'stand'
  const rad = (CAL_TILT * Math.PI) / 180
  const tan = Math.tan(rad)
  const hidden = stand ? (CAL_BASE_HEIGHT - CAL_BASE_FLOOR) / Math.cos(rad) : 0
  // Drawing mm (top-left origin) → plate mm (centre of the visible face, y up).
  const P = (x: number, y: number): [number, number] => [x - W / 2, CAL_H / 2 - y]
  const bottom = -CAL_H / 2 - hidden

  // Plate: rounded; square bottom corners when it goes into the base.
  const r = CAL_RADIUS
  const rounded = offset([rect(-W / 2 + r, bottom + r, W / 2 - r, CAL_H / 2 - r)], r)
  const outline = stand ? union([...rounded, rect(-W / 2, bottom, W / 2, 0)]) : rounded

  // Panel outlines.
  const panel = (x0: number, y0: number, x1: number, y1: number) => {
    const [a, b] = P(x0, y1)
    const [c, d] = P(x1, y0)
    const outer = offset([rect(a + 6, b + 6, c - 6, d - 6)], 6)
    return clip(outer, offset(outer, -CAL_PANEL_LINE), ClipperLib.ClipType.ctDifference)
  }
  const panels = [...panel(6, 20, 224, 75), ...panel(6, 80, 224, 174)]

  // Buttons with their labels.
  const { months, dates } = calendarButtons(o.lang, o.monthNames)
  const discs: Path[] = []
  const labels: Path[] = []
  for (const btn of [...months, ...dates]) {
    const [cx, cy] = P(btn.x, btn.y)
    discs.push(circle(cx, cy, btn.r, 64))
    const t = await textOutline(btn.label, fontOpt, 10)
    if (!t.length) continue
    const b = boundsMm(t)
    const k = Math.min((btn.r * 0.95) / (b.maxY - b.minY), (btn.r * 1.5) / (b.maxX - b.minX))
    labels.push(...transform(t, (x, y) => [cx + (x - (b.minX + b.maxX) / 2) * k, cy + (y - (b.minY + b.maxY) / 2) * k]))
  }

  // Header: logo on the right, text on the left; panel labels.
  const fitInto = (paths: Path[], x0: number, x1: number, yc: number, hMax: number, align: 'left' | 'right') => {
    if (!paths.length) return { paths: [] as Path[], w: 0 }
    const b = boundsMm(paths)
    const k = Math.min(hMax / (b.maxY - b.minY), (x1 - x0) / (b.maxX - b.minX))
    const w = (b.maxX - b.minX) * k
    const left = align === 'left' ? x0 : x1 - w
    return { paths: transform(paths, (x, y) => [left + (x - b.minX) * k, yc + (y - (b.minY + b.maxY) / 2) * k]), w }
  }
  const [hx0, hy] = P(9, 11)
  const [hx1] = P(221, 0)
  const logo = o.logo?.length ? fitInto(o.logo, hx1 - 60, hx1, hy, 13, 'right') : { paths: [], w: 0 }
  const headerText = o.header.trim() ? await textOutline(o.header.trim(), fontOpt, 10) : []
  const header = fitInto(headerText, hx0, hx1 - (logo.w ? logo.w + 6 : 0), hy, 9, 'left')
  const L = CAL_LABELS[o.lang]
  const [lx] = P(13, 0)
  const monthLabel = fitInto(await textOutline(L.month, fontOpt, 10), lx, lx + 60, P(0, 28)[1], 5.5, 'left')
  const dateLabel = fitInto(await textOutline(L.date, fontOpt, 10), lx, lx + 60, P(0, 88)[1], 5.5, 'left')

  // Solids, three levels only: plate 0..T, then buttons together with the header, labels, logo
  // and panel lines up to T+2 (button colour), then the numbers on the buttons up to T+2.6.
  const plate = slab(outline, 0, T)
  if (stand) {
    // Bevel the bottom edge to the tilt so the plate sits flat on the slot floor.
    const pos = plate.getAttribute('position')
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i) - bottom) < 1e-4) pos.setY(i, bottom + (T - pos.getZ(i)) * tan)
    pos.needsUpdate = true
    plate.computeVertexNormals()
  }
  const buttons = slab(
    union([...discs, ...panels, ...header.paths, ...logo.paths, ...monthLabel.paths, ...dateLabel.paths]),
    T,
    T + CAL_BUTTON,
  )
  const ink = slab(union(labels), T + CAL_BUTTON, T + CAL_BUTTON + CAL_INK)

  // Rings: one for a month button, one for a date button.
  const ring = (rIn: number, cx: number, cy: number, z = 0) =>
    slab(clip([circle(cx, cy, rIn + CAL_RING_WALL, 96)], [circle(cx, cy, rIn, 96)], ClipperLib.ClipType.ctDifference), z, z + CAL_RING_H)
  const mR = months[0].r + CAL_RING_FIT
  const dR = dates[0].r + CAL_RING_FIT
  const rings = mergeGeometries([ring(mR, -mR - 4, 0), ring(dR, dR + 4, 0)])!
  const m = months[Math.min(11, Math.max(0, o.today.month - 1))]
  const d = dates[Math.min(30, Math.max(0, o.today.date - 1))]
  const ringsPlaced = mergeGeometries([ring(mR, ...P(m.x, m.y), T), ring(dR, ...P(d.x, d.y), T)])!

  // Desk base: a bar with a slot leaning back by the tilt.
  let base: THREE.BufferGeometry | undefined
  if (stand) {
    const D = CAL_BASE_DEPTH
    const BH = CAL_BASE_HEIGHT
    const F = CAL_BASE_FLOOR
    const c = CAL_BASE_CHAMFER
    const w = (T + 2 * CAL_FIT) / Math.cos(rad)
    const s0 = CAL_SLOT_FRONT
    const lean = (BH - F) * tan
    base = prismX(
      [
        [-D / 2, 0],
        [D / 2, 0],
        [D / 2, BH - c],
        [D / 2 - c, BH],
        [s0 + w + lean, BH],
        [s0 + w, F],
        [s0, F],
        [s0 + lean, BH],
        [-D / 2 + c, BH],
        [-D / 2, BH - c],
      ],
      -W / 2,
      W / 2,
    )
  }

  // Preview: flat as printed, or leaning in the base.
  let view = { plate: plate as THREE.BufferGeometry, parts: [buttons, ink, ringsPlaced] }
  if (base) {
    const upright = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1)
    const pose = new THREE.Matrix4().makeRotationX(-rad).multiply(upright)
    const corner = new THREE.Vector3(0, bottom, T).applyMatrix4(pose)
    pose.premultiply(new THREE.Matrix4().makeTranslation(-corner.x, CAL_SLOT_FRONT + CAL_FIT - corner.y, CAL_BASE_FLOOR - corner.z))
    view = { plate: mergeGeometries([plate.clone().applyMatrix4(pose), base])!, parts: view.parts.map((g) => g.clone().applyMatrix4(pose)) }
  }
  const text = mergeGeometries(view.parts)!
  view.plate.computeBoundingBox()
  text.computeBoundingBox()
  const vb = view.plate.boundingBox!.clone().union(text.boundingBox!)
  return {
    plate: view.plate,
    text,
    parts: view.parts,
    width: vb.max.x - vb.min.x,
    length: vb.max.y - vb.min.y,
    height: vb.max.z - vb.min.z,
    print: { all: mergeGeometries([plate, buttons, ink])!, plate, buttons, ink, rings, base },
    hidden,
    plateHeight: CAL_H + hidden,
  }
}
