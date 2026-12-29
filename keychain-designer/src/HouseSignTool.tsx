import { useEffect, useRef, useState } from 'react'
import { saveStl } from './exportStl'
import { FontPicker } from './FontPicker'
import { FONTS, type FontOption } from './fonts'
import {
  buildHouseSign,
  HSIGN_HEIGHT,
  HSIGN_LENGTHS,
  HSIGN_MAX_LINES,
  HSIGN_THICK,
  HSIGN_TILT,
  type HouseSignLogoPlace,
  type HouseSignModel,
  type HouseSignStyle,
} from './geometry'
import { loadImage, traceImage, type LoadedImage } from './imageTrace'
import { Color3mfButton, ColorField, PreviewCard } from './shared'

const MAX_CHARS = 60

/** ASCII-only file name (Chrome drops names with Thai combining marks). */
function stemOf(text: string) {
  const clean = text.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
  return clean ? `nameplate-${clean}` : 'nameplate'
}

/** Name / house-number plate, 20 × 8 cm: plain, or bevelled to lean back in a desk base. */
export default function HouseSignTool({ dark }: { dark: boolean }) {
  const [text, setText] = useState('99/123')
  const [font, setFont] = useState<FontOption>(FONTS.find((f) => f.id === 'kanit')!)
  const [style, setStyle] = useState<HouseSignStyle>('flat')
  const [plateColor, setPlateColor] = useState('#ffffff')
  const [inkColor, setInkColor] = useState('#1e2f6b')
  const [model, setModel] = useState<HouseSignModel | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [logoImg, setLogoImg] = useState<LoadedImage | null>(null)
  const [length, setLength] = useState(HSIGN_LENGTHS[0])
  const [logoPlace, setLogoPlace] = useState<HouseSignLogoPlace>('left')
  const [logoInvert, setLogoInvert] = useState(false)
  const [logoLevel, setLogoLevel] = useState(40)
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const buildId = useRef(0)

  const openLogo = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('กรุณาเลือกไฟล์รูป (PNG, JPG, WEBP หรือ SVG)')
      return
    }
    try {
      const img = await loadImage(file)
      setLogoInvert(img.darkBackground)
      if (!logoImg) setLength(HSIGN_LENGTHS[1]) // first logo: suggest the longer plate
      setLogoImg(img)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เปิดไฟล์รูปไม่สำเร็จ')
    }
  }

  useEffect(() => {
    const id = ++buildId.current
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const traced = logoImg ? traceImage(logoImg, logoInvert, logoLevel / 100, 40) : null
        const m = await buildHouseSign(text, font, style, traced ? { paths: traced.paths, place: logoPlace } : undefined, length)
        if (id !== buildId.current) return
        setModel(m)
        setError(
          logoImg && !traced
            ? 'ไม่พบลายในโลโก้ ลองปรับ "ระดับการแยกลาย" หรือกด "สลับลายกับพื้น"'
            : text.trim() && m && m.textHeight === 0
              ? 'ฟอนต์นี้ไม่มีตัวอักษรที่พิมพ์ ลองเปลี่ยนฟอนต์'
              : '',
        )
      } catch (e) {
        if (id === buildId.current) setError(e instanceof Error ? e.message : 'สร้างโมเดลไม่สำเร็จ')
      } finally {
        if (id === buildId.current) setBusy(false)
      }
    }, 150)
    return () => clearTimeout(t)
  }, [text, font, style, logoImg, logoPlace, logoInvert, logoLevel, length])

  const lines = text.split('\n')
  const off = !model || busy
  const stem = stemOf(text)

  return (
    <main className="workspace">
      <PreviewCard model={model} busy={busy} topColor={inkColor} plateColor={plateColor} dark={dark} emptyText="พิมพ์ชื่อหรือเลขที่บ้าน" />

      <section className="panel card">
        <div className="field">
          <label>แบบป้าย</label>
          <div className="segmented" role="group" aria-label="แบบป้าย">
            <button className={style === 'flat' ? 'selected' : ''} aria-pressed={style === 'flat'} onClick={() => setStyle('flat')}>
              ป้ายปกติ
            </button>
            <button className={style === 'stand' ? 'selected' : ''} aria-pressed={style === 'stand'} onClick={() => setStyle('stand')}>
              ตั้งโต๊ะ (มีฐาน)
            </button>
          </div>
          <div className="sub">
            ป้ายขนาด {length / 10} × {HSIGN_HEIGHT / 10} cm หนา {HSIGN_THICK} mm
            {style === 'stand'
              ? ` · ขอบล่างตัดเอียง ${HSIGN_TILT}° เสียบลงฐานแล้วป้ายเอนไปด้านหลัง (จมในฐาน ~${model ? model.hidden.toFixed(0) : 8} mm) ฐานพิมพ์แยกแล้วประกอบภายหลัง`
              : ' · ติดผนังด้วยเทปกาวสองหน้าหรือกาว'}
          </div>
        </div>

        <div className="field">
          <label htmlFor="hs-text">ข้อความบนป้าย</label>
          <textarea
            id="hs-text"
            className="text-input"
            rows={2}
            value={text}
            maxLength={MAX_CHARS}
            placeholder="เช่น 99/123 หรือชื่อ"
            onChange={(e) => setText(e.target.value.split('\n').slice(0, HSIGN_MAX_LINES).join('\n'))}
          />
          <div className="sub">
            กด Enter ขึ้นบรรทัดใหม่ได้ (สูงสุด {HSIGN_MAX_LINES} บรรทัด) · ตัวอักษรย่อขยายให้พอดีกรอบและจัดกึ่งกลางให้เอง · บรรทัดล่างเล็กกว่าบรรทัดบน ถ้ายาวจะย่อเฉพาะบรรทัดล่างก่อน
            {model && model.textHeight > 0 && ` · ตัวอักษรสูง ~${model.textHeight.toFixed(0)} mm`}
            {lines.length > 1 && ' (บรรทัดยาวสุดเป็นตัวกำหนดขนาด)'}
          </div>
          {error && <div className="error">{error}</div>}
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
            {logoImg ? <span className="dz-name">🖼️ {logoImg.name} · คลิกเพื่อเปลี่ยนโลโก้</span> : <span>🖼️ อัปโหลดโลโก้ (คลิกหรือลากมาวาง)</span>}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            hidden
            onChange={(e) => {
              openLogo(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {logoImg && (
            <>
              <div className="segmented" role="group" aria-label="ตำแหน่งโลโก้">
                {(
                  [
                    ['left', 'ซ้าย'],
                    ['right', 'ขวา'],
                    ['corner', 'มุมซ้ายบน'],
                  ] as const
                ).map(([v, label]) => (
                  <button key={v} className={logoPlace === v ? 'selected' : ''} aria-pressed={logoPlace === v} onClick={() => setLogoPlace(v)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="row">
                <label htmlFor="hs-level">ระดับการแยกลาย</label>
                <span className="value">{logoLevel}%</span>
              </div>
              <input id="hs-level" type="range" min={5} max={95} step={1} value={logoLevel} onChange={(e) => setLogoLevel(Number(e.target.value))} />
              <label className="check">
                <input type="checkbox" checked={logoInvert} onChange={(e) => setLogoInvert(e.target.checked)} />
                สลับลายกับพื้น (ใช้กับลายสีอ่อนบนพื้นเข้ม)
              </label>
              <div className="row">
                <label>ความยาวป้าย</label>
              </div>
              <div className="segmented" role="group" aria-label="ความยาวป้าย">
                {HSIGN_LENGTHS.map((l, i) => (
                  <button key={l} className={length === l ? 'selected' : ''} aria-pressed={length === l} onClick={() => setLength(l)}>
                    {l / 10} cm{i === 1 ? ' (แนะนำเมื่อมีโลโก้)' : ''}
                  </button>
                ))}
              </div>
              <button
                className="dl-btn"
                onClick={() => {
                  setLogoImg(null)
                  setLength(HSIGN_LENGTHS[0])
                }}
              >
                เอาโลโก้ออก
              </button>
            </>
          )}
          <div className="sub">
            โลโก้นูนสีเดียวกับตัวอักษร · ซ้าย/ขวา: โลโก้สูงเต็มกรอบ ตัวอักษรอยู่ข้างๆ · มุมซ้ายบน: โลโก้เล็กลง ตัวอักษรเลื่อนลงมาใช้ความกว้างได้เต็มป้าย ·
            ใช้ PNG พื้นใสหรือพื้นขาวได้ผลดีที่สุด เส้นที่บางกว่า ~0.8 mm อาจพิมพ์ไม่ชัด
          </div>
        </div>

        <div className="field">
          <label>ฟอนต์</label>
          <FontPicker value={font} onChange={setFont} />
        </div>

        <ColorField label="สีป้าย" value={plateColor} onChange={setPlateColor} />
        <ColorField label="สีตัวอักษรและเส้นขอบ" value={inkColor} onChange={setInkColor} />

        <div className="field download">
          <label>ดาวน์โหลดไฟล์</label>
          <Color3mfButton disabled={off} filename={`${stem}-color.3mf`} objects={() => (model ? [
                    { name: 'sign', parts: [{ name: 'plate', geometry: model.print.plate, color: plateColor }, { name: 'text', geometry: model.print.design, color: inkColor }] },
                    ...(model.base ? [{ name: 'stand', parts: [{ name: 'stand', geometry: model.base, color: plateColor }] }] : []),
                  ] : null)} />
          <div className="download-grid">
            <button className="dl-btn primary" disabled={off} onClick={() => model && saveStl(model.print.sign, `${stem}-sign.stl`)}>
              <span className="dl-dot" style={{ background: inkColor }} />
              ป้าย
            </button>
            {style === 'stand' && (
              <button className="dl-btn" disabled={off || !model?.base} onClick={() => model?.base && saveStl(model.base, `nameplate-stand-${length / 10}cm.stl`)}>
                <span className="dl-dot" style={{ background: plateColor }} />
                ฐานตั้งโต๊ะ ({length / 10} cm)
              </button>
            )}
          </div>
          <div className="sub">
            ป้ายกับตัวอักษรเป็นชิ้นเดียวกัน พิมพ์นอนหงาย ไม่ต้องใช้ support · ตัวอักษรและเส้นขอบสีอื่น: ตั้งเปลี่ยนสีเส้นที่ความสูง{' '}
            <b>{HSIGN_THICK} mm</b>
            {style === 'stand' &&
              ' · ฐานใช้ได้กับป้ายตั้งโต๊ะทุกป้ายที่ยาวเท่ากัน (มี 2 ขนาด: 20 cm และ 23 cm) พิมพ์เก็บไว้ได้เลย · ประกอบ: เสียบป้ายลงร่องฐานให้ขอบที่ตัดเอียงวางราบ (หยอดกาวกันหลุดได้)'}
          </div>
        </div>
      </section>
    </main>
  )
}
