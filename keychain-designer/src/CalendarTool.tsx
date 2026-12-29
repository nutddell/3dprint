import type * as THREE from 'three'
import { useEffect, useRef, useState } from 'react'
import { saveStl } from './exportStl'
import { FontPicker } from './FontPicker'
import { FONTS, type FontOption } from './fonts'
import {
  buildCalendar,
  CAL_BUTTON,
  CAL_H,
  CAL_INK,
  CAL_LABELS,
  CAL_THICK,
  CAL_W,
  type CalendarLang,
  type CalendarModel,
  type CalendarStyle,
} from './geometry'
import { loadImage, traceImage, type LoadedImage } from './imageTrace'
import { Color3mfButton, ColorField, PreviewCard } from './shared'

const HEADER_MAX = 40

/** Perpetual desk calendar: header text + logo, month and date buttons, loose rings, desk base. */
export default function CalendarTool({ dark }: { dark: boolean }) {
  const [lang, setLang] = useState<CalendarLang>('th')
  const [header, setHeader] = useState(CAL_LABELS.th.header)
  const [monthNames, setMonthNames] = useState(false)
  const [style, setStyle] = useState<CalendarStyle>('stand')
  const [font, setFont] = useState<FontOption>(FONTS.find((f) => f.id === 'kanit')!)
  const [plateColor, setPlateColor] = useState('#1f2f4d')
  const [buttonColor, setButtonColor] = useState('#f5efe0')
  const [inkColor, setInkColor] = useState('#f39c12')
  const [ringColor, setRingColor] = useState('#f39c12')
  const [logoImg, setLogoImg] = useState<LoadedImage | null>(null)
  const [logoInvert, setLogoInvert] = useState(false)
  const [logoLevel, setLogoLevel] = useState(40)
  const [dragging, setDragging] = useState(false)
  const [model, setModel] = useState<CalendarModel | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const buildId = useRef(0)
  const now = new Date()
  const today = { month: now.getMonth() + 1, date: now.getDate() }

  const switchLang = (l: CalendarLang) => {
    // Keep a custom header; swap only the default greeting.
    if (header === CAL_LABELS[lang].header) setHeader(CAL_LABELS[l].header)
    setLang(l)
  }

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

  useEffect(() => {
    const id = ++buildId.current
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const traced = logoImg ? traceImage(logoImg, logoInvert, logoLevel / 100, 40) : null
        const m = await buildCalendar({ lang, header, monthNames, style, logo: traced?.paths, today }, font)
        if (id !== buildId.current) return
        setModel(m)
        setError(logoImg && !traced ? 'ไม่พบลายในโลโก้ ลองปรับระดับการแยกลาย หรือกดสลับลายกับพื้น' : '')
      } catch (e) {
        if (id === buildId.current) setError(e instanceof Error ? e.message : 'สร้างโมเดลไม่สำเร็จ')
      } finally {
        if (id === buildId.current) setBusy(false)
      }
    }, 250)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, header, monthNames, style, font, logoImg, logoInvert, logoLevel])

  const off = !model || busy
  const stem = `calendar-${lang}`
  const save = (g: THREE.BufferGeometry | undefined, name: string) => g && saveStl(g, `${stem}-${name}.stl`)

  return (
    <main className="workspace">
      <PreviewCard
        model={model}
        busy={busy}
        topColor={inkColor}
        plateColor={plateColor}
        partColors={[buttonColor, inkColor, ringColor]}
        dark={dark}
        emptyText="กำลังสร้างปฏิทิน…"
      />

      <section className="panel card">
        <div className="field">
          <label>ภาษา</label>
          <div className="segmented" role="group" aria-label="ภาษา">
            <button className={lang === 'th' ? 'selected' : ''} aria-pressed={lang === 'th'} onClick={() => switchLang('th')}>
              🇹🇭 ภาษาไทย
            </button>
            <button className={lang === 'en' ? 'selected' : ''} aria-pressed={lang === 'en'} onClick={() => switchLang('en')}>
              🇬🇧 English
            </button>
          </div>
          <div className="sub">
            ขนาดหน้าปฏิทิน {CAL_W / 10} × {CAL_H / 10} cm · ปุ่มเดือน 1–12 และวันที่ 1–31 สูง {CAL_BUTTON} mm
          </div>
        </div>

        <div className="field">
          <label htmlFor="cal-header">ข้อความด้านบน</label>
          <input
            id="cal-header"
            className="text-input"
            value={header}
            maxLength={HEADER_MAX}
            placeholder="เช่น สวัสดีปีใหม่, ขอแสดงความยินดี, นายทดสอบ ร่มเย็น"
            onChange={(e) => setHeader(e.target.value)}
          />
          {error && <div className="error">{error}</div>}
        </div>

        <div className="field">
          <label>ปุ่มเดือนแสดงเป็น</label>
          <div className="segmented" role="group" aria-label="ปุ่มเดือน">
            <button className={!monthNames ? 'selected' : ''} aria-pressed={!monthNames} onClick={() => setMonthNames(false)}>
              ตัวเลข 1–12
            </button>
            <button className={monthNames ? 'selected' : ''} aria-pressed={monthNames} onClick={() => setMonthNames(true)}>
              {lang === 'th' ? 'ชื่อเดือน (ม.ค.)' : 'Month name (JAN)'}
            </button>
          </div>
        </div>

        <div className="field">
          <label>โลโก้มุมขวาบน (ไม่ใส่ก็ได้)</label>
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
          {logoImg && (
            <>
              <div className="row">
                <label htmlFor="cal-level">ระดับการแยกลาย</label>
                <span className="value">{logoLevel}%</span>
              </div>
              <input id="cal-level" type="range" min={5} max={95} step={1} value={logoLevel} onChange={(e) => setLogoLevel(Number(e.target.value))} />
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
          <label>รูปแบบ</label>
          <div className="segmented" role="group" aria-label="รูปแบบ">
            <button className={style === 'stand' ? 'selected' : ''} aria-pressed={style === 'stand'} onClick={() => setStyle('stand')}>
              ตั้งโต๊ะ (มีฐาน)
            </button>
            <button className={style === 'flat' ? 'selected' : ''} aria-pressed={style === 'flat'} onClick={() => setStyle('flat')}>
              แผ่นเรียบ (แขวน/วาง)
            </button>
          </div>
          <div className="sub">
            {style === 'stand'
              ? `แผ่นยาวลงไปอีก ${model ? model.hidden.toFixed(1) : '…'} mm สำหรับเสียบฐาน (รวม ${model ? (model.plateHeight / 10).toFixed(1) : '…'} cm) ขอบล่างตัดเอียง 15° ฐานพิมพ์แยกแล้วเสียบ`
              : 'แผ่นเรียบ ไม่มีฐาน'}
          </div>
        </div>

        <div className="field">
          <label>ฟอนต์</label>
          <FontPicker value={font} onChange={setFont} />
        </div>

        <ColorField label="สีพื้น" value={plateColor} onChange={setPlateColor} />
        <ColorField label="สีปุ่ม (รวมข้อความด้านบน โลโก้ และเส้นกรอบช่อง)" value={buttonColor} onChange={setButtonColor} />
        <ColorField label="สีตัวเลขบนปุ่ม" value={inkColor} onChange={setInkColor} />
        <ColorField label="สีกรอบครอบปุ่ม" value={ringColor} onChange={setRingColor} />

        <div className="field download">
          <label>ดาวน์โหลดไฟล์</label>
          <Color3mfButton disabled={off} filename={`${stem}-color.3mf`} objects={() => (model ? [
                    {
                      name: 'calendar',
                      parts: [
                        { name: 'base', geometry: model.print.plate, color: plateColor },
                        { name: 'buttons', geometry: model.print.buttons, color: buttonColor },
                        { name: 'numbers', geometry: model.print.ink, color: inkColor },
                      ],
                    },
                    { name: 'rings', parts: [{ name: 'rings', geometry: model.print.rings, color: ringColor }] },
                    ...(model.print.base ? [{ name: 'stand', parts: [{ name: 'stand', geometry: model.print.base, color: plateColor }] }] : []),
                  ] : null)} />
          <div className="download-grid">
            <button className="dl-btn primary" disabled={off} onClick={() => save(model?.print.all, 'plate')}>
              <span className="dl-dot" style={{ background: inkColor }} />
              หน้าปฏิทิน (ไฟล์เดียว)
            </button>
            <button className="dl-btn" disabled={off} onClick={() => save(model?.print.rings, 'rings')}>
              <span className="dl-dot" style={{ background: ringColor }} />
              กรอบครอบปุ่ม (2 ชิ้น)
            </button>
            {style === 'stand' && (
              <button className="dl-btn" disabled={off} onClick={() => save(model?.print.base, 'stand')}>
                <span className="dl-dot" style={{ background: plateColor }} />
                ฐานตั้งโต๊ะ
              </button>
            )}
          </div>
          <div className="sub">
            พิมพ์ 3 ชั้นสี: พื้น 0–{CAL_THICK} mm → ปุ่ม ข้อความด้านบน โลโก้ เส้นกรอบ {CAL_THICK}–{CAL_THICK + CAL_BUTTON} mm → ตัวเลขบนปุ่ม ·
            เครื่องสีเดียว: โหลด “หน้าปฏิทิน” แล้วตั้งเปลี่ยนสีที่ <b>{CAL_THICK} mm</b> และ <b>{CAL_THICK + CAL_BUTTON} mm</b>
          </div>
          <div className="sub">เครื่องหลายสี (AMS/CFS): ใช้ปุ่ม 3MF พร้อมสีด้านบนสะดวกสุด หรือโหลด STL แยกสีด้านล่าง ลากเข้า slicer พร้อมกันแล้วรวมเป็นวัตถุเดียว</div>
          <div className="download-grid">
            <button className="dl-btn" disabled={off} onClick={() => save(model?.print.plate, 'part-base')}>
              <span className="dl-dot" style={{ background: plateColor }} />
              แยกสี: พื้น
            </button>
            <button className="dl-btn" disabled={off} onClick={() => save(model?.print.buttons, 'part-buttons')}>
              <span className="dl-dot" style={{ background: buttonColor }} />
              แยกสี: ปุ่ม
            </button>
            <button className="dl-btn" disabled={off} onClick={() => save(model?.print.ink, 'part-text')}>
              <span className="dl-dot" style={{ background: inkColor }} />
              แยกสี: ตัวเลขบนปุ่ม
            </button>
          </div>
          <div className="sub">
            ตัวเลขนูนบนปุ่ม {CAL_INK} mm · กรอบครอบปุ่มวางสวมปุ่มเดือน/วันที่ของวันนี้ ย้ายได้ทุกวัน · ตัวอย่างแสดงกรอบที่วันนี้ ({today.date}/{today.month})
          </div>
        </div>
      </section>
    </main>
  )
}
