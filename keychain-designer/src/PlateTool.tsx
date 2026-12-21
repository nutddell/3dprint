import { useEffect, useRef, useState } from 'react'
import { saveStl } from './exportStl'
import { FontPicker } from './FontPicker'
import { FONTS, type FontOption } from './fonts'
import { buildLicensePlate, PLATE_SIZE, PLATE_THICK, type PlateKind, type PlateModel } from './geometry'
import { PROVINCES } from './provinces'
import { ColorField, PreviewCard } from './shared'

const NUMBER_MAX = 4
const HEAD_MAX = 4

/** Licence-plate keychain: car (50 × 25) or motorbike (30 × 30), keyring hole top left. */
export default function PlateTool({ dark }: { dark: boolean }) {
  const [kind, setKind] = useState<PlateKind>('moto')
  const [head, setHead] = useState('2กน')
  const [province, setProvince] = useState('ขอนแก่น')
  const [number, setNumber] = useState('1534')
  const [font, setFont] = useState<FontOption>(FONTS.find((f) => f.id === 'sarabun')!)
  const [plateColor, setPlateColor] = useState('#ffffff')
  const [inkColor, setInkColor] = useState('#8fded3')
  const [model, setModel] = useState<PlateModel | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const buildId = useRef(0)

  useEffect(() => {
    const id = ++buildId.current
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const m = await buildLicensePlate(kind, head, province, number, font)
        if (id !== buildId.current) return
        setModel(m)
        setError('')
      } catch (e) {
        if (id === buildId.current) setError(e instanceof Error ? e.message : 'สร้างโมเดลไม่สำเร็จ')
      } finally {
        if (id === buildId.current) setBusy(false)
      }
    }, 150)
    return () => clearTimeout(t)
  }, [kind, head, province, number, font])

  const size = PLATE_SIZE[kind]
  const off = !model || busy
  const stem = `plate-${kind}-${number.replace(/\D/g, '') || 'x'}`

  return (
    <main className="workspace">
      <PreviewCard model={model} busy={busy} topColor={inkColor} plateColor={plateColor} dark={dark} emptyText="กรอกทะเบียนเพื่อดูตัวอย่าง" />

      <section className="panel card">
        <div className="field">
          <label>ประเภทป้าย</label>
          <div className="segmented" role="group" aria-label="ประเภทป้าย">
            <button className={kind === 'moto' ? 'selected' : ''} aria-pressed={kind === 'moto'} onClick={() => setKind('moto')}>
              🏍️ มอเตอร์ไซค์ (3 × 3 cm)
            </button>
            <button className={kind === 'car' ? 'selected' : ''} aria-pressed={kind === 'car'} onClick={() => setKind('car')}>
              🚗 รถยนต์ (5 × 2.5 cm)
            </button>
          </div>
          <div className="sub">
            ขนาด {size.w / 10} × {size.h / 10} cm · มีรูใส่พวงกุญแจที่มุมซ้ายบน ·{' '}
            {kind === 'moto' ? 'จัด 3 บรรทัดแบบป้ายมอเตอร์ไซค์' : 'จัดแบบป้ายรถยนต์จริง: หมวด + เลขทะเบียนบรรทัดบน จังหวัดบรรทัดล่าง'}
          </div>
        </div>

        <div className="field">
          <label htmlFor="pl-head">เลขนำ + หมวด</label>
          <input
            id="pl-head"
            className="text-input"
            value={head}
            maxLength={HEAD_MAX}
            placeholder="เช่น 2กน หรือ กข"
            onChange={(e) => setHead(e.target.value.replace(/\s/g, ''))}
          />
        </div>

        <div className="field">
          <label htmlFor="pl-prov">จังหวัด</label>
          <select id="pl-prov" className="text-input" value={province} onChange={(e) => setProvince(e.target.value)}>
            {PROVINCES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="pl-num">เลขทะเบียน (ไม่เกิน {NUMBER_MAX} หลัก)</label>
          <input
            id="pl-num"
            className="text-input"
            inputMode="numeric"
            value={number}
            placeholder="เช่น 1534"
            onChange={(e) => setNumber(e.target.value.replace(/\D/g, '').slice(0, NUMBER_MAX))}
          />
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
            <button className="dl-btn primary" disabled={off} onClick={() => model && saveStl(model.sign, `${stem}.stl`)}>
              <span className="dl-dot" style={{ background: inkColor }} />
              ป้ายทะเบียน
            </button>
          </div>
          <div className="sub">
            ป้ายกับตัวอักษรเป็นชิ้นเดียวกัน พิมพ์นอนหงาย ไม่ต้องใช้ support · ตัวอักษรและเส้นขอบสีอื่น: ตั้งเปลี่ยนสีเส้นที่ความสูง{' '}
            <b>{PLATE_THICK} mm</b> · ตัวอักษรเล็กมาก แนะนำหัวฉีด 0.4 mm ชั้นละ 0.12–0.16 mm
          </div>
        </div>
      </section>
    </main>
  )
}
