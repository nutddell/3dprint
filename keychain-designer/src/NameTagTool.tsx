import { useEffect, useMemo, useRef, useState } from 'react'
import { saveStl } from './exportStl'
import { FontPicker } from './FontPicker'
import { FONTS, type FontOption } from './fonts'
import { buildNameTag, PLATE_THICK, TAG_H, TAG_MAX_W, TAG_EMOJI_SHARE, TAG_SHAPES, TAG_W, tagShapeSvg, type NameTagModel, type TagLogoPlace, type TagShape } from './geometry'
import { loadImage, traceImage, type LoadedImage } from './imageTrace'
import { EMOJI_GROUPS, EMOJIS, cleanEmoji, isEmoji } from './emojis'
import { Color3mfButton, ColorField, PreviewCard } from './shared'

const NAME_MAX = 24

const SHAPE_LABEL: Record<TagShape, string> = {
  rounded: 'ขอบตรง',
  wave: 'คลื่น',
  scallop: 'ลูกไม้',
  stamp: 'แสตมป์',
  ticket: 'ตั๋ว',
  capsule: 'แคปซูล',
}

// Show the picker in the same outline emoji font that gets printed.
let emojiCssDone = false
function useEmojiCss() {
  useEffect(() => {
    if (emojiCssDone) return
    emojiCssDone = true
    const st = document.createElement('style')
    st.textContent = `@font-face{font-family:'kd-emoji';src:url('${import.meta.env.BASE_URL}fonts/NotoEmoji-Bold.ttf') format('truetype');font-display:swap;}`
    document.head.appendChild(st)
  }, [])
}

/** Name tag keychain: car-plate size, choice of edge shape, name with cute emoji. */
export default function NameTagTool({ dark }: { dark: boolean }) {
  useEmojiCss()
  const [name, setName] = useState('🐱 Mali 💖')
  const [shape, setShape] = useState<TagShape>('wave')
  const [border, setBorder] = useState(true)
  const [emojiShare, setEmojiShare] = useState(TAG_EMOJI_SHARE)
  const [font, setFont] = useState<FontOption>(FONTS.find((f) => f.id === 'mitr')!)
  const [plateColor, setPlateColor] = useState('#ffffff')
  const [inkColor, setInkColor] = useState('#f28cb1')
  const [model, setModel] = useState<NameTagModel | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [logoImg, setLogoImg] = useState<LoadedImage | null>(null)
  const [logoPlace, setLogoPlace] = useState<TagLogoPlace>('left')
  const [logoInvert, setLogoInvert] = useState(false)
  const [logoLevel, setLogoLevel] = useState(40)
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const buildId = useRef(0)
  const input = useRef<HTMLInputElement>(null)
  const shapes = useMemo(() => Object.fromEntries(TAG_SHAPES.map((s) => [s, tagShapeSvg(s)])) as Record<TagShape, string>, [])

  // Emoji the font cannot draw would silently disappear: warn about them.
  const unsupported = Array.from(cleanEmoji(name)).filter((ch) => isEmoji(ch) && !EMOJIS.includes(ch))

  useEffect(() => {
    const id = ++buildId.current
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const traced = logoImg ? traceImage(logoImg, logoInvert, logoLevel / 100, 40) : null
        const m = await buildNameTag(name, shape, font, border, traced ? { paths: traced.paths, place: logoPlace } : undefined, emojiShare)
        if (id !== buildId.current) return
        setModel(m)
        setError(logoImg && !traced ? 'ไม่พบลายในโลโก้ ลองปรับระดับการแยกลาย หรือกดสลับลายกับพื้น' : '')
      } catch (e) {
        if (id === buildId.current) setError(e instanceof Error ? e.message : 'สร้างโมเดลไม่สำเร็จ')
      } finally {
        if (id === buildId.current) setBusy(false)
      }
    }, 150)
    return () => clearTimeout(t)
  }, [name, shape, font, border, emojiShare, logoImg, logoPlace, logoInvert, logoLevel])

  const openLogo = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('กรุณาเลือกไฟล์ SVG หรือรูป (PNG, JPG, WEBP)')
      return
    }
    try {
      const img = await loadImage(file)
      setLogoInvert(img.darkBackground)
      setLogoImg(img)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เปิดไฟล์โลโก้ไม่สำเร็จ')
    }
  }

  const setLimited = (v: string) => setName(Array.from(v).slice(0, NAME_MAX).join(''))

  // Insert at the cursor (or the end) so emoji can go before, inside or after the name.
  const addEmoji = (e: string) => {
    const el = input.current
    const at = el?.selectionStart ?? name.length
    const end = el?.selectionEnd ?? at
    const next = name.slice(0, at) + e + name.slice(end)
    if (Array.from(next).length > NAME_MAX) return
    setName(next)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(at + e.length, at + e.length)
    })
  }

  const off = !model || busy
  const tagW = model?.tagWidth ?? TAG_W
  const stem = `nametag-${shape}${logoImg ? '-logo' : ''}`

  return (
    <main className="workspace">
      <PreviewCard model={model} busy={busy} topColor={inkColor} plateColor={plateColor} dark={dark} emptyText="พิมพ์ชื่อเพื่อดูตัวอย่าง" />

      <section className="panel card">
        <div className="field">
          <label htmlFor="nt-name">ชื่อ (บรรทัดเดียว)</label>
          <input id="nt-name" ref={input} className="text-input" value={name} placeholder="เช่น 🐱 Mali 💖" onChange={(e) => setLimited(e.target.value)} />
          <div className="sub">
            {Array.from(name).length}/{NAME_MAX} ตัว · ขนาด {(tagW / 10).toFixed(1)} × {TAG_H / 10} cm · ตัวอักษรปรับขนาดให้พอดีป้ายเอง
          </div>
          {unsupported.length > 0 && (
            <div className="error">อิโมจิ {unsupported.join(' ')} พิมพ์ไม่ได้ เลือกจากรายการด้านล่างแทน</div>
          )}
          {error && <div className="error">{error}</div>}
        </div>

        <div className="field">
          <label>เพิ่มอิโมจิ</label>
          <div className="sub" style={{ marginTop: 0 }}>
            วางเคอร์เซอร์ตรงที่อยากใส่ (หน้า กลาง หรือหลังชื่อ) แล้วกดอิโมจิ
          </div>
          <div className="row">
            <label>ขนาดอิโมจิ (ต่อ 1 ตัว)</label>
          </div>
          <div className="segmented" role="group" aria-label="ขนาดอิโมจิ">
            {(
              [
                [0.1, 'เล็ก 10%'],
                [0.15, 'กลาง 15%'],
                [0.2, 'ใหญ่ 20%'],
              ] as const
            ).map(([v, label]) => (
              <button key={v} className={emojiShare === v ? 'selected' : ''} aria-pressed={emojiShare === v} onClick={() => setEmojiShare(v)}>
                {label}
              </button>
            ))}
          </div>
          <div className="sub">อิโมจิแต่ละตัวจองพื้นที่ไว้เท่านี้ (อย่างน้อย 6 mm) ไม่เล็กลงตามความยาวชื่อ ตัวอักษรใช้พื้นที่ที่เหลือ</div>
          {EMOJI_GROUPS.map((g) => (
            <div key={g.label}>
              <div className="sub">{g.label}</div>
              <div className="emoji-grid">
                {g.items.map((e) => (
                  <button key={e} className="emoji-btn" title={e} onClick={() => addEmoji(e)}>
                    {e}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="field">
          <label>โลโก้ (ไม่ใส่ก็ได้)</label>
          <div
            className={`dropzone small ${dragging ? 'over' : ''} ${logoImg ? 'has' : ''}`}
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              openLogo(e.dataTransfer.files[0])
            }}
          >
            {logoImg ? <span className="dz-name">🖼️ {logoImg.name} · คลิกเพื่อเปลี่ยนโลโก้</span> : <span>🖼️ อัปโหลดโลโก้ SVG / PNG (คลิกหรือลากมาวาง)</span>}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/svg+xml,.svg,image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              openLogo(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <div className="sub">
            ใส่โลโก้แล้วป้ายจะยาวขึ้นเป็น 6–{TAG_MAX_W / 10} cm ตามสัดส่วนโลโก้ เพื่อให้ชื่อไม่เล็กลง
          </div>
          {logoImg && (
            <>
              <div className="segmented" role="group" aria-label="ตำแหน่งโลโก้">
                {(
                  [
                    ['left', 'โลโก้ซ้าย'],
                    ['right', 'โลโก้ขวา'],
                  ] as const
                ).map(([v, label]) => (
                  <button key={v} className={logoPlace === v ? 'selected' : ''} aria-pressed={logoPlace === v} onClick={() => setLogoPlace(v)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="row">
                <label htmlFor="nt-level">ระดับการแยกลาย</label>
                <span className="value">{logoLevel}%</span>
              </div>
              <input id="nt-level" type="range" min={5} max={95} step={1} value={logoLevel} onChange={(e) => setLogoLevel(Number(e.target.value))} />
              <label className="check">
                <input type="checkbox" checked={logoInvert} onChange={(e) => setLogoInvert(e.target.checked)} />
                สลับลายกับพื้น (ใช้กับลายสีอ่อนบนพื้นเข้ม)
              </label>
              <button className="dl-btn" onClick={() => setLogoImg(null)}>
                เอาโลโก้ออก
              </button>
            </>
          )}
        </div>

        <div className="field">
          <label>ขอบป้าย</label>
          <div className="art-grid">
            {TAG_SHAPES.map((s) => (
              <button key={s} className={`art-btn${shape === s ? ' selected' : ''}`} aria-pressed={shape === s} onClick={() => setShape(s)}>
                <svg viewBox={`${-TAG_W / 2 - 1} ${-TAG_H / 2 - 1} ${TAG_W + 2} ${TAG_H + 2}`} className="tag-shape">
                  <path d={shapes[s]} fillRule="evenodd" />
                </svg>
                {SHAPE_LABEL[s]}
              </button>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" checked={border} onChange={(e) => setBorder(e.target.checked)} /> มีเส้นขอบด้านใน
          </label>
        </div>

        <div className="field">
          <label>ฟอนต์</label>
          <FontPicker value={font} onChange={setFont} />
        </div>

        <ColorField label="สีป้าย" value={plateColor} onChange={setPlateColor} />
        <ColorField label="สีชื่อและเส้นขอบ" value={inkColor} onChange={setInkColor} />

        <div className="field download">
          <label>ดาวน์โหลดไฟล์</label>
          <Color3mfButton disabled={off} filename={`${stem}-color.3mf`} objects={() => (model ? [{ name: 'nametag', parts: [{ name: 'tag', geometry: model.plate, color: plateColor }, { name: 'name', geometry: model.text, color: inkColor }] }] : null)} />
          <div className="download-grid">
            <button className="dl-btn primary" disabled={off} onClick={() => model && saveStl(model.sign, `${stem}.stl`)}>
              <span className="dl-dot" style={{ background: inkColor }} />
              ป้ายชื่อ
            </button>
          </div>
          <div className="sub">
            ป้ายกับชื่อเป็นชิ้นเดียวกัน พิมพ์นอนหงาย ไม่ต้องใช้ support · ชื่อและเส้นขอบสีอื่น: ตั้งเปลี่ยนสีเส้นที่ความสูง <b>{PLATE_THICK} mm</b> ·
            อิโมจิมีรายละเอียดเล็ก แนะนำหัวฉีด 0.4 mm ชั้นละ 0.12–0.16 mm
          </div>
        </div>
      </section>
    </main>
  )
}
