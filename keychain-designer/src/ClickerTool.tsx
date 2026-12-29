import { useEffect, useRef, useState } from 'react'
import { ART_PRESETS, artPresetFile, artPresetUrl } from './clickerArt'
import { loadImage, traceImage, type LoadedImage } from './imageTrace'
import { fileStem, saveStl } from './exportStl'
import { FONTS, type FontOption } from './fonts'
import {
  buildClicker,
  buildClickerArt,
  buildClickerV1,
  CLICKER_LENGTH,
  CLICKER_WIDTH,
  MX_DEFAULTS,
  type ClickerModel,
  type ClickerParams,
  type ClickerTextPlace,
  type ClickerV1Model,
} from './geometry'
import { Color3mfButton, ColorField, PreviewCard } from './shared'
import { FontPicker } from './FontPicker'

const MAX_CHARS = 12
const SETTINGS_KEY = 'clicker-switch'
const VERSION_KEY = 'clicker-version'
type Version = 'v1' | 'v2' | 'v3'
const ART_MAX_CHARS = 6

type ArtSource = { kind: 'preset'; id: string } | { kind: 'upload'; img: LoadedImage }

// Traced outlines of the ready-made pictures, made once per page load.
const presetTraces = new Map<string, Promise<ReturnType<typeof traceImage>>>()
function tracePreset(id: string) {
  let t = presetTraces.get(id)
  if (!t) {
    const preset = ART_PRESETS.find((a) => a.id === id)!
    t = loadImage(artPresetFile(preset)).then((img) => traceImage(img, false, 0.4, 40))
    presetTraces.set(id, t)
  }
  return t
}

const FIELDS: { key: keyof ClickerParams; label: string; hint: string }[] = [
  { key: 'hole', label: 'รูเพลท (ด้าน)', hint: 'MX = 14.0' },
  { key: 'plate', label: 'ความหนาเพลท', hint: 'MX = 1.5' },
  { key: 'below', label: 'ความลึกใต้เพลท (ตัวสวิตช์ + ขา)', hint: 'ตัวล่าง ~5 + ขา ~3.3 + เผื่อ' },
  { key: 'undercut', label: 'ช่องใต้เพลท (ให้คลิปล็อก)', hint: 'ใหญ่กว่ารูเล็กน้อย' },
  { key: 'stemTop', label: 'ปลายก้านสูงจากเพลท', hint: 'วัดจากผิวบนเพลทถึงปลายก้าน' },
  { key: 'crossArm', label: 'รูกากบาท: ความยาวแขน', hint: 'ก้าน MX ~4.0 + เผื่อ' },
  { key: 'crossWidth', label: 'รูกากบาท: ความกว้างแขน', hint: 'ก้าน MX ~1.2 + เผื่อ' },
  { key: 'socketDepth', label: 'ความลึกรูกากบาท', hint: '~3.6' },
  { key: 'boss', label: 'แกนรอบรูกากบาท (Ø)', hint: '~5.6' },
]

function loadSettings(): ClickerParams {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY)
    if (saved) return { ...MX_DEFAULTS, ...JSON.parse(saved) }
  } catch {
    /* storage unavailable */
  }
  return MX_DEFAULTS
}

/** Name clicker keychain: housing for a keyboard (MX-style) switch + keycap lid with the name. */
export default function ClickerTool({ dark }: { dark: boolean }) {
  const [text, setText] = useState('Nora')
  const [font, setFont] = useState<FontOption>(FONTS.find((f) => f.id === 'poppins')!)
  const [bodyColor, setBodyColor] = useState('#f6e7a6')
  const [nameColor, setNameColor] = useState('#d62828')
  const [params, setParams] = useState<ClickerParams>(loadSettings)
  const [exploded, setExploded] = useState(false)
  const [version, setVersion] = useState<Version>(() => {
    try {
      const v = localStorage.getItem(VERSION_KEY)
      return v === 'v1' || v === 'v3' ? v : 'v2'
    } catch {
      return 'v2'
    }
  })
  const [model, setModel] = useState<ClickerModel | ClickerV1Model | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [art, setArt] = useState<ArtSource>({ kind: 'preset', id: 'car' })
  const [artText, setArtText] = useState('EV')
  const [place, setPlace] = useState<ClickerTextPlace>('auto')
  const [uploadIsLines, setUploadIsLines] = useState(false)
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const buildId = useRef(0)

  const openFile = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('กรุณาเลือกไฟล์รูป (PNG, JPG, WEBP หรือ SVG)')
      return
    }
    try {
      setArt({ kind: 'upload', img: await loadImage(file) })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เปิดไฟล์รูปไม่สำเร็จ')
    }
  }

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(params))
    } catch {
      /* storage unavailable */
    }
  }, [params])

  useEffect(() => {
    try {
      localStorage.setItem(VERSION_KEY, version)
    } catch {
      /* storage unavailable */
    }
  }, [version])

  useEffect(() => {
    const id = ++buildId.current
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        let m: ClickerModel | ClickerV1Model | null
        let msg = ''
        if (version === 'v3') {
          const traced = art.kind === 'preset' ? await tracePreset(art.id) : traceImage(art.img, art.img.darkBackground, 0.4, 40)
          const mode = art.kind === 'preset' ? ART_PRESETS.find((a) => a.id === art.id)!.mode : uploadIsLines ? 'asis' : 'outline'
          m = traced ? await buildClickerArt(traced.paths, artText, font, mode, place, params) : null
          if (!m) msg = 'ไม่พบลายในรูป ลองใช้รูปที่ลายเข้มบนพื้นขาว หรือ PNG พื้นใส'
          else if (artText.trim() && 'textHeight' in m && (m.textHeight as number) < 2)
            msg = 'ตัวอักษรเล็กมาก (ต่ำกว่า 2 mm) อาจพิมพ์ไม่ชัด ลองเลือก "อัตโนมัติ" หรือ "ตัวใหญ่ ตัดเส้น"'
        } else {
          m = version === 'v1' ? await buildClickerV1(text, font, params) : await buildClicker(text, font, params)
        }
        if (id !== buildId.current) return
        setModel(m)
        setError(msg)
      } catch (e) {
        if (id === buildId.current) setError(e instanceof Error ? e.message : 'สร้างโมเดลไม่สำเร็จ')
      } finally {
        if (id === buildId.current) setBusy(false)
      }
    }, 150)
    return () => clearTimeout(t)
  }, [text, font, params, version, art, artText, place, uploadIsLines])

  const off = !model || busy
  const stem = version === 'v3' ? fileStem(`clicker-art-${art.kind === 'preset' ? art.id : 'pic'}-${artText}`) : fileStem(text ? `clicker-${text}` : 'clicker')
  const hasName = !!model && model.nameHeight > 0
  const v2 = model && 'colorChangeAt' in model ? model : null
  const v1 = model && !('colorChangeAt' in model) ? model : null

  return (
    <main className="workspace">
      <PreviewCard
        model={model}
        busy={busy}
        topColor={bodyColor}
        partColors={[bodyColor, nameColor]}
        plateColor={bodyColor}
        dark={dark}
        emptyText={version === 'v3' ? 'เลือกรูปเพื่อดูตัวอย่าง' : 'พิมพ์ชื่อเพื่อดูตัวอย่าง'}
        explode={{ on: exploded, onToggle: () => setExploded(!exploded) }}
      />

      <section className="panel card">
        <div className="field">
          <label>รุ่น</label>
          <div className="segmented" role="group" aria-label="รุ่น">
            <button className={version === 'v2' ? 'selected' : ''} aria-pressed={version === 'v2'} onClick={() => setVersion('v2')}>
              v2 · ชื่อติดฝา
            </button>
            <button className={version === 'v3' ? 'selected' : ''} aria-pressed={version === 'v3'} onClick={() => setVersion('v3')}>
              v3 · รูป+ตัวอักษร
            </button>
            <button className={version === 'v1' ? 'selected' : ''} aria-pressed={version === 'v1'} onClick={() => setVersion('v1')}>
              v1 · แบบเดิม
            </button>
          </div>
        </div>

        {version === 'v3' ? (
          <>
            <div className="field">
              <label>รูป (กดเลือก หรืออัปโหลดเอง)</label>
              <div className="art-grid">
                {ART_PRESETS.map((a) => (
                  <button
                    key={a.id}
                    className={`art-btn ${art.kind === 'preset' && art.id === a.id ? 'selected' : ''}`}
                    aria-pressed={art.kind === 'preset' && art.id === a.id}
                    title={a.name}
                    onClick={() => setArt({ kind: 'preset', id: a.id })}
                  >
                    <img src={artPresetUrl(a)} alt="" />
                    <span>{a.name}</span>
                  </button>
                ))}
              </div>
              <div
                className={`dropzone small ${dragging ? 'over' : ''} ${art.kind === 'upload' ? 'has' : ''}`}
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragging(false)
                  openFile(e.dataTransfer.files[0])
                }}
              >
                {art.kind === 'upload' ? (
                  <span className="dz-name">🖼️ {art.img.name} · คลิกเพื่อเปลี่ยนรูป</span>
                ) : (
                  <span>🖼️ อัปโหลดรูปเอง (คลิกหรือลากมาวาง)</span>
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                hidden
                onChange={(e) => {
                  openFile(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              {art.kind === 'upload' && (
                <label className="check">
                  <input type="checkbox" checked={uploadIsLines} onChange={(e) => setUploadIsLines(e.target.checked)} />
                  รูปนี้เป็นลายเส้นอยู่แล้ว (ใช้เส้นตามรูป ไม่ต้องแปลง)
                </label>
              )}
              <div className="sub">
                รูปจะถูกแปลงเป็นลายเส้นให้อัตโนมัติ · ใช้รูปไอคอน/รูปเงาสีเข้มบนพื้นขาว หรือ PNG พื้นใส ได้ผลดีที่สุด (ฝากว้างแค่ 36 × 17 mm
                รายละเอียดเล็กๆ จะหาย)
              </div>
            </div>

            <div className="field">
              <label htmlFor="clk-art-text">ตัวอักษรในรูป</label>
              <input
                id="clk-art-text"
                className="text-input"
                value={artText}
                maxLength={ART_MAX_CHARS}
                placeholder="เช่น EV"
                onChange={(e) => setArtText(e.target.value)}
              />
              <div className="segmented" role="group" aria-label="วางตัวอักษร">
                <button className={place === 'auto' ? 'selected' : ''} aria-pressed={place === 'auto'} onClick={() => setPlace('auto')}>
                  อัตโนมัติ
                </button>
                <button className={place === 'inside' ? 'selected' : ''} aria-pressed={place === 'inside'} onClick={() => setPlace('inside')}>
                  ในช่องว่าง
                </button>
                <button className={place === 'cut' ? 'selected' : ''} aria-pressed={place === 'cut'} onClick={() => setPlace('cut')}>
                  ตัวใหญ่ ตัดเส้น
                </button>
              </div>
              <div className="sub">
                {Array.from(artText).length}/{ART_MAX_CHARS} ตัวอักษร · เว้นว่างได้ถ้าอยากได้รูปอย่างเดียว · อัตโนมัติ: ใส่ในช่องว่างของรูป
                ถ้าเล็กเกินจะขยายเป็น 4.5 mm แล้วตัดเส้นที่ทับออก
                {model && 'textHeight' in model && (model.textHeight as number) > 0 && ` · ตัวอักษรสูง ~${(model.textHeight as number).toFixed(1)} mm`}
              </div>
              {error && <div className="error">{error}</div>}
            </div>
          </>
        ) : (
        <div className="field">
          <label htmlFor="clk-text">ชื่อบนฝา</label>
          <input id="clk-text" className="text-input" value={text} maxLength={MAX_CHARS} placeholder="พิมพ์ชื่อ" onChange={(e) => setText(e.target.value)} />
          <div className="sub">
            {Array.from(text).length}/{MAX_CHARS} ตัวอักษร · ขนาดชิ้นงานคงที่ {CLICKER_LENGTH} × {CLICKER_WIDTH} mm ตัวอักษรย่อขยายให้พอดีฝา
            {hasName && ` (สูง ~${model!.nameHeight.toFixed(1)} mm)`}
          </div>
          {error && <div className="error">{error}</div>}
        </div>
        )}

        <div className="field">
          <label>ฟอนต์</label>
          <FontPicker value={font} onChange={setFont} />
        </div>

        <ColorField label="สีตัวเรือนและฝา" value={bodyColor} onChange={setBodyColor} />
        <ColorField label={version === 'v3' ? 'สีลายและตัวอักษร' : 'สีชื่อ'} value={nameColor} onChange={setNameColor} />

        {version !== 'v1' ? (
          <div className="field download">
            <label>ดาวน์โหลดไฟล์</label>
            <Color3mfButton
              disabled={off || !v2}
              filename={`${stem}-color.3mf`}
              objects={() =>
                v2
                  ? [
                      { name: 'housing', parts: [{ name: 'housing', geometry: v2.print.base, color: bodyColor }] },
                      {
                        name: 'cap',
                        parts: [
                          { name: 'cap', geometry: v2.print.lidBody, color: bodyColor },
                          ...(v2.print.lidName ? [{ name: 'name', geometry: v2.print.lidName, color: nameColor }] : []),
                        ],
                      },
                    ]
                  : null
              }
            />
            <div className="download-grid">
              <button className="dl-btn" disabled={off || !v2} onClick={() => v2 && saveStl(v2.print.base, `${stem}-base.stl`)}>
                <span className="dl-dot" style={{ background: bodyColor }} />
                ฐาน (ตัวเรือน + ห่วง)
              </button>
              <button className="dl-btn" disabled={off || !v2} onClick={() => v2 && saveStl(v2.print.lid, `${stem}-cap.stl`)}>
                <span className="dl-dot" style={{ background: nameColor }} />
                {version === 'v3' ? 'ฝา (พร้อมลาย)' : 'ฝา (พร้อมชื่อ)'}
              </button>
              <button className="dl-btn primary" disabled={off || !v2} onClick={() => v2 && saveStl(v2.print.all, `${stem}-all.stl`)}>
                <span className="dl-dot" style={{ background: bodyColor }} />
                ทั้งหมด (ฐาน + ฝา)
              </button>
            </div>
            <div className="sub">
              ไฟล์วางตามท่าพิมพ์แล้ว ไม่ต้องใช้ support: ฐานตั้งตามปกติ, ฝาหงายชื่อขึ้น (ขอบรอบฝากับแกนกากบาทวางบนฐานพิมพ์)
              {hasName && v2 && (
                <>
                  {' '}· {version === 'v3' ? 'ลายสีอื่น' : 'ชื่อสีอื่น'}: ตั้งเปลี่ยนสีเส้นที่ความสูง <b>{v2.colorChangeAt.toFixed(1)} mm</b> (ผิวบนของฝา)
                </>
              )}
              {' '}· ประกอบ: กดสวิตช์ลงรูเพลทจนคลิปล็อก แล้วเสียบฝาลงบนก้านกากบาท
            </div>
          </div>
        ) : (
          <div className="field download">
            <label>ดาวน์โหลดไฟล์</label>
            <Color3mfButton
              disabled={off || !v1}
              filename={`${stem}-v1-color.3mf`}
              objects={() =>
                v1
                  ? [
                      { name: 'housing', parts: [{ name: 'housing', geometry: v1.print.base, color: bodyColor }] },
                      { name: 'cap', parts: [{ name: 'cap', geometry: v1.print.lid, color: bodyColor }] },
                      ...(hasName ? [{ name: 'name', parts: [{ name: 'name', geometry: v1.print.name, color: nameColor }] }] : []),
                    ]
                  : null
              }
            />
            <div className="download-grid">
              <button className="dl-btn" disabled={off || !v1} onClick={() => v1 && saveStl(v1.print.base, `${stem}-v1-housing.stl`)}>
                <span className="dl-dot" style={{ background: bodyColor }} />
                ตัวเรือน + ห่วง
              </button>
              <button className="dl-btn" disabled={off || !v1} onClick={() => v1 && saveStl(v1.print.lid, `${stem}-v1-cap.stl`)}>
                <span className="dl-dot" style={{ background: bodyColor }} />
                ฝา (keycap)
              </button>
              <button className="dl-btn primary" disabled={off || !v1 || !hasName} onClick={() => v1 && saveStl(v1.print.name, `${stem}-v1-name.stl`)}>
                <span className="dl-dot" style={{ background: nameColor }} />
                ชื่อ
              </button>
            </div>
            <div className="sub">
              ไฟล์วางตามท่าพิมพ์แล้ว: ตัวเรือนตั้งตามปกติ, ฝาคว่ำหน้าลง (ไม่ต้องใช้ support), ชื่อวางราบ · ประกอบ: กดสวิตช์ลงรูเพลทจนคลิปล็อก
              เสียบฝาลงบนก้านกากบาท แล้ววางชื่อลงร่องบนฝา (ทากาว)
            </div>
          </div>
        )}

        <details className="field shop-settings">
          <summary>ตั้งค่าสวิตช์ (สำหรับร้าน)</summary>
          <div className="sub">
            ค่าเริ่มต้นเป็นขนาด Cherry MX โดยประมาณ วัดสวิตช์ที่ใช้จริงด้วยเวอร์เนียแล้วปรับ ค่าจะจำไว้ในเครื่องนี้ (mm)
          </div>
          <div className="settings-grid">
            {FIELDS.map((f) => (
              <label key={f.key} className="setting">
                <span>{f.label}</span>
                <input
                  type="number"
                  step={0.05}
                  value={params[f.key]}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    if (Number.isFinite(v) && v > 0) setParams({ ...params, [f.key]: v })
                  }}
                />
                <small>{f.hint}</small>
              </label>
            ))}
          </div>
          <button className="dl-btn" onClick={() => setParams(MX_DEFAULTS)}>
            คืนค่าเริ่มต้น
          </button>
        </details>
      </section>
    </main>
  )
}
