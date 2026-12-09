import { useEffect, useRef, useState } from 'react'
import { saveStl } from './exportStl'
import { FontPicker } from './FontPicker'
import { FONTS, type FontOption } from './fonts'
import {
  buildHouseSign,
  HSIGN_HEIGHT,
  HSIGN_LENGTH,
  HSIGN_MAX_LINES,
  HSIGN_THICK,
  HSIGN_TILT,
  type HouseSignModel,
  type HouseSignStyle,
} from './geometry'
import { ColorField, PreviewCard } from './shared'

const MAX_CHARS = 40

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
  const buildId = useRef(0)

  useEffect(() => {
    const id = ++buildId.current
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const m = await buildHouseSign(text, font, style)
        if (id !== buildId.current) return
        setModel(m)
        setError(text.trim() && m && m.textHeight === 0 ? 'ฟอนต์นี้ไม่มีตัวอักษรที่พิมพ์ ลองเปลี่ยนฟอนต์' : '')
      } catch (e) {
        if (id === buildId.current) setError(e instanceof Error ? e.message : 'สร้างโมเดลไม่สำเร็จ')
      } finally {
        if (id === buildId.current) setBusy(false)
      }
    }, 150)
    return () => clearTimeout(t)
  }, [text, font, style])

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
            ป้ายขนาดคงที่ {HSIGN_LENGTH / 10} × {HSIGN_HEIGHT / 10} cm หนา {HSIGN_THICK} mm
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
            กด Enter ขึ้นบรรทัดใหม่ได้ (สูงสุด {HSIGN_MAX_LINES} บรรทัด) · ตัวอักษรย่อขยายให้พอดีกรอบและจัดกึ่งกลางให้เอง
            {model && model.textHeight > 0 && ` · ตัวอักษรสูง ~${model.textHeight.toFixed(0)} mm`}
            {lines.length > 1 && ' (บรรทัดยาวสุดเป็นตัวกำหนดขนาด)'}
          </div>
          {error && <div className="error">{error}</div>}
        </div>

        <div className="field">
          <label>ฟอนต์</label>
          <FontPicker value={font} onChange={setFont} />
        </div>

        <ColorField label="สีป้าย" value={plateColor} onChange={setPlateColor} />
        <ColorField label="สีตัวอักษรและเส้นขอบ" value={inkColor} onChange={setInkColor} />

        <div className="field download">
          <label>ดาวน์โหลดไฟล์ STL</label>
          <div className="download-grid">
            <button className="dl-btn primary" disabled={off} onClick={() => model && saveStl(model.print.sign, `${stem}-sign.stl`)}>
              <span className="dl-dot" style={{ background: inkColor }} />
              ป้าย
            </button>
            {style === 'stand' && (
              <button className="dl-btn" disabled={off || !model?.base} onClick={() => model?.base && saveStl(model.base, 'nameplate-stand.stl')}>
                <span className="dl-dot" style={{ background: plateColor }} />
                ฐานตั้งโต๊ะ
              </button>
            )}
          </div>
          <div className="sub">
            ป้ายกับตัวอักษรเป็นชิ้นเดียวกัน พิมพ์นอนหงาย ไม่ต้องใช้ support · ตัวอักษรและเส้นขอบสีอื่น: ตั้งเปลี่ยนสีเส้นที่ความสูง{' '}
            <b>{HSIGN_THICK} mm</b>
            {style === 'stand' &&
              ' · ฐานใช้ได้กับป้ายตั้งโต๊ะทุกป้าย (ขนาดเท่ากัน) พิมพ์เก็บไว้ได้เลย · ประกอบ: เสียบป้ายลงร่องฐานให้ขอบที่ตัดเอียงวางราบ (หยอดกาวกันหลุดได้)'}
          </div>
        </div>
      </section>
    </main>
  )
}
