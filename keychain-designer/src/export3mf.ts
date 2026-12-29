import * as THREE from 'three'
import { strToU8, zipSync } from 'fflate'

/**
 * Colour 3MF export.
 *
 * STL files carry no colour, so after loading them every part has to be given its filament by
 * hand. This writes one 3MF where each object is made of parts, and every part is already given a
 * filament slot (one slot per distinct colour, in the order the colours first appear):
 *
 * - `Metadata/model_settings.config` (Bambu Studio / OrcaSlicer / Creality Print format): the
 *   "extruder" of every part, so the slicer opens the file with the parts already on their slots.
 *   These slicers read it for 3MF files made by other programs too.
 * - Core 3MF `basematerials` with a display colour per part, for viewers that show 3MF colours
 *   (Windows 3D Viewer, PrusaSlicer preview, …).
 *
 * The slicer's own slot colours stay whatever the user has loaded (e.g. their AMS), so the file
 * comes with a legend of which slot is which colour.
 */

export interface ColorPart {
  name: string
  geometry: THREE.BufferGeometry
  /** CSS hex colour, e.g. "#ff8800". */
  color: string
}

export interface ColorObject {
  name: string
  parts: ColorPart[]
}

/** Which filament slot (1-based) each distinct colour gets: the order colours first appear in. */
export function filamentSlots(objects: ColorObject[]): string[] {
  const slots: string[] = []
  for (const o of objects) for (const p of o.parts) if (!slots.includes(norm(p.color))) slots.push(norm(p.color))
  return slots
}

const norm = (c: string) => c.trim().toLowerCase()
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Indexed mesh with welded vertices (shared corners), as the 3MF format expects. */
function meshXml(geo: THREE.BufferGeometry): { xml: string; minZ: number; box: THREE.Box3 } {
  const g = geo.index ? geo.toNonIndexed() : geo
  const pos = g.getAttribute('position')
  const key = (i: number) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`
  const ids = new Map<string, number>()
  const verts: string[] = []
  const tris: string[] = []
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  const idOf = (i: number) => {
    const k = key(i)
    let id = ids.get(k)
    if (id === undefined) {
      id = verts.length
      ids.set(k, id)
      v.fromBufferAttribute(pos, i)
      box.expandByPoint(v)
      verts.push(`<vertex x="${v.x.toFixed(4)}" y="${v.y.toFixed(4)}" z="${v.z.toFixed(4)}"/>`)
    }
    return id
  }
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const a = idOf(i)
    const b = idOf(i + 1)
    const c = idOf(i + 2)
    if (a === b || b === c || a === c) continue // degenerate after welding
    tris.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`)
  }
  if (g !== geo) g.dispose()
  return { xml: `<mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh>`, minZ: box.min.z, box }
}

/** Build the 3MF file (zip) for the given objects. */
export function build3mf(objects: ColorObject[]): Uint8Array {
  const slots = filamentSlots(objects)
  const materials = slots.map((c, i) => `<base name="Filament ${i + 1}" displaycolor="${c.toUpperCase()}FF"/>`).join('')

  let nextId = 2 // 1 is the material group
  const resources: string[] = []
  const build: string[] = []
  const settings: string[] = []
  let cursorX = 0
  const GAP = 10 // mm between objects on the plate

  for (const obj of objects) {
    const parts = obj.parts.filter((p) => p.geometry.getAttribute('position')?.count)
    if (!parts.length) continue
    const meshes = parts.map((p) => ({ p, id: nextId++, ...meshXml(p.geometry) }))
    const objId = nextId++
    const box = new THREE.Box3()
    for (const m of meshes) box.union(m.box)
    for (const m of meshes) {
      const slot = slots.indexOf(norm(m.p.color))
      resources.push(`<object id="${m.id}" type="model" name="${esc(m.p.name)}" pid="1" pindex="${slot}">${m.xml}</object>`)
    }
    resources.push(
      `<object id="${objId}" type="model" name="${esc(obj.name)}"><components>${meshes
        .map((m) => `<component objectid="${m.id}"/>`)
        .join('')}</components></object>`,
    )
    // Lay objects side by side, each standing on the bed.
    const tx = cursorX - box.min.x
    const ty = -(box.min.y + box.max.y) / 2
    const tz = -box.min.z
    cursorX += box.max.x - box.min.x + GAP
    build.push(`<item objectid="${objId}" transform="1 0 0 0 1 0 0 0 1 ${tx.toFixed(4)} ${ty.toFixed(4)} ${tz.toFixed(4)}"/>`)
    settings.push(
      `<object id="${objId}"><metadata key="name" value="${esc(obj.name)}"/><metadata key="extruder" value="${
        slots.indexOf(norm(meshes[0].p.color)) + 1
      }"/>${meshes
        .map(
          (m) =>
            `<part id="${m.id}" subtype="normal_part"><metadata key="name" value="${esc(m.p.name)}"/><metadata key="extruder" value="${
              slots.indexOf(norm(m.p.color)) + 1
            }"/></part>`,
        )
        .join('')}</object>`,
    )
  }

  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Application">Nawamin3DPrint keychain-designer</metadata>
<metadata name="Title">${esc(objects[0]?.name ?? 'model')}</metadata>
<resources><basematerials id="1">${materials}</basematerials>${resources.join('\n')}</resources>
<build>${build.join('')}</build>
</model>`
  const config = `<?xml version="1.0" encoding="UTF-8"?>\n<config>${settings.join('\n')}</config>\n`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
<Default Extension="config" ContentType="text/xml"/>
</Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`
  return zipSync(
    {
      '[Content_Types].xml': strToU8(contentTypes),
      '_rels/.rels': strToU8(rels),
      '3D/3dmodel.model': strToU8(model),
      'Metadata/model_settings.config': strToU8(config),
    },
    { level: 6 },
  )
}

/** Download the colour 3MF. */
export function save3mf(objects: ColorObject[], filename: string) {
  const data = build3mf(objects)
  const blob = new Blob([data.buffer as ArrayBuffer], { type: 'model/3mf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.3mf') ? filename : `${filename}.3mf`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
