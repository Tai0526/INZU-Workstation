import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { TrackPlace, VehicleState } from '@/lib/tracking/replay'

export interface MapVehicle { id: string; label: string; lat: number; lng: number; heading: number; state: VehicleState; color: string; selected?: boolean }
export interface MapLine { key: string; points: [number, number][]; color: string; weight?: number; opacity?: number }
export interface MapDot { key: string; lat: number; lng: number; label: string; color: string }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
function icon(v: MapVehicle): L.DivIcon {
  const size = v.selected ? 30 : 24
  const inner = v.state === 'moving'
    ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24" style="transform:rotate(${Math.round(v.heading)}deg);display:block"><circle cx="12" cy="12" r="11" fill="${v.color}" stroke="#fff" stroke-width="2"/><path d="M12 5l5 12-5-3-5 3z" fill="#fff"/></svg>`
    : `<svg width="${size}" height="${size}" viewBox="0 0 24 24" style="display:block;opacity:${v.state === 'stopped' ? 1 : 0.6}"><circle cx="12" cy="12" r="11" fill="${v.color}" stroke="#fff" stroke-width="2"/><rect x="8" y="8" width="8" height="8" rx="1" fill="#fff"/></svg>`
  const tag = `<span style="position:absolute;left:50%;top:100%;transform:translateX(-50%);margin-top:1px;white-space:nowrap;border-radius:4px;padding:0 4px;font:600 10px/15px system-ui;color:#fff;background:${v.selected ? '#D16B21' : 'rgba(15,27,51,.85)'}">${esc(v.label)}</span>`
  return L.divIcon({ className: '', html: `<div style="position:relative">${inner}${tag}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] })
}

/** The map: vehicles, their paths and named places. Leaflet owns the DOM; we feed it changes. */
export default function TrackingMap({ vehicles, lines = [], dots = [], places, fitTo, fitKey, follow, onPick, onPickDot, className }: {
  vehicles: MapVehicle[]; lines?: MapLine[]; dots?: MapDot[]; places: TrackPlace[]
  /** Zoom to these points whenever fitKey changes (not on every move). */
  fitTo: [number, number][]; fitKey: string
  /** Keep this vehicle in view. */
  follow?: string
  onPick?: (id: string) => void
  onPickDot?: (key: string) => void
  className?: string
}) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const markers = useRef(new Map<string, { m: L.Marker; look: string }>())
  const drawn = useRef(new Map<string, { l: L.Polyline; line: MapLine }>())
  const dotLayer = useRef<L.LayerGroup | null>(null)
  const placeLayer = useRef<L.LayerGroup | null>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  const pickDot = useRef(onPickDot)
  pickDot.current = onPickDot

  useEffect(() => {
    if (!el.current) return
    const host = document.createElement('div')
    host.style.height = '100%'
    el.current.appendChild(host)
    const m = L.map(host, { preferCanvas: true, zoomSnap: 0.5 }).setView([-12.18, 25.48], 11)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(m)
    placeLayer.current = L.layerGroup().addTo(m)
    dotLayer.current = L.layerGroup().addTo(m)
    map.current = m
    const ro = new ResizeObserver(() => m.invalidateSize())
    ro.observe(host)
    return () => {
      ro.disconnect()
      host.remove()
      const old = [...[...drawn.current.values()].map((d) => d.l), placeLayer.current!, dotLayer.current!]
      map.current = null; markers.current.clear(); drawn.current.clear()
      // Leaflet can have a canvas redraw waiting that remove() doesn't cancel. Let it run first,
      // then take the lines off before the canvas they are drawn on.
      requestAnimationFrame(() => { old.forEach((l) => l.remove()); m.remove() })
    }
  }, [])

  useEffect(() => {
    const g = placeLayer.current
    if (!g) return
    g.clearLayers()
    const named = new Set<string>()
    for (const p of places) {
      const poly = L.polygon(p.points.map((q) => [q.lat, q.lng] as [number, number]), { color: '#0F1B33', weight: 1, opacity: 0.5, fillColor: '#C9A227', fillOpacity: 0.12, interactive: false }).addTo(g)
      if (named.has(p.name)) continue
      named.add(p.name)
      poly.bindTooltip(esc(p.name), { permanent: true, direction: 'top', className: 'track-place' })
    }
  }, [places])

  useEffect(() => {
    const m = map.current
    if (!m) return
    const keep = new Set(lines.map((l) => l.key))
    for (const [k, d] of drawn.current) if (!keep.has(k)) { d.l.remove(); drawn.current.delete(k) }
    for (const line of lines) {
      const old = drawn.current.get(line.key)
      if (old?.line === line) continue
      old?.l.remove()
      drawn.current.set(line.key, { line, l: L.polyline(line.points, { color: line.color, weight: line.weight ?? 4, opacity: line.opacity ?? 0.9, interactive: false }).addTo(m) })
    }
  }, [lines])

  useEffect(() => {
    const g = dotLayer.current
    if (!g) return
    g.clearLayers()
    for (const d of dots) L.circleMarker([d.lat, d.lng], { radius: 6, color: '#fff', weight: 2, fillColor: d.color, fillOpacity: 1 }).bindTooltip(esc(d.label)).on('click', () => pickDot.current?.(d.key)).addTo(g)
  }, [dots])

  useEffect(() => {
    const m = map.current
    if (!m) return
    const seen = new Set<string>()
    for (const v of vehicles) {
      seen.add(v.id)
      const look = `${v.state}|${v.state === 'moving' ? Math.round(v.heading / 5) : 0}|${v.color}|${v.label}|${!!v.selected}`
      const cur = markers.current.get(v.id)
      if (cur) {
        cur.m.setLatLng([v.lat, v.lng])
        if (cur.look !== look) { cur.m.setIcon(icon(v)); cur.m.setZIndexOffset(v.selected ? 1000 : v.state === 'moving' ? 500 : 0); cur.look = look }
      } else {
        const mk = L.marker([v.lat, v.lng], { icon: icon(v), title: v.label, zIndexOffset: v.selected ? 1000 : v.state === 'moving' ? 500 : 0 }).addTo(m)
        mk.on('click', () => pick.current?.(v.id))
        markers.current.set(v.id, { m: mk, look })
      }
    }
    for (const [id, x] of markers.current) if (!seen.has(id)) { x.m.remove(); markers.current.delete(id) }
    const f = follow && vehicles.find((v) => v.id === follow)
    // Recentre only when it nears the edge, so the map isn't always sliding.
    if (f && !m.getBounds().pad(-0.2).contains([f.lat, f.lng])) m.panTo([f.lat, f.lng], { animate: false })
  }, [vehicles, follow])

  useEffect(() => {
    if (map.current && fitTo.length) map.current.fitBounds(L.latLngBounds(fitTo), { padding: [40, 40], maxZoom: 15, animate: false })
    // Only when the caller asks for a new fit, not on every position update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey])

  // isolate: keeps Leaflet's high z-indexes under the app's menus and dialogs.
  return <div ref={el} className={className} style={{ isolation: 'isolate' }} />
}
