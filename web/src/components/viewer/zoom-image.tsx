import * as React from "react"

const MAX_SCALE = 6
const DOUBLE_TAP_MS = 300
const SWIPE_PX = 60

type Point = { x: number; y: number }
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v))

export function ZoomImage({
  src,
  alt,
  onSwipe,
}: {
  src: string
  alt: string
  onSwipe?: (direction: 1 | -1) => void
}) {
  const box = React.useRef<HTMLDivElement>(null)
  const img = React.useRef<HTMLImageElement>(null)
  const view = React.useRef({ scale: 1, x: 0, y: 0 })
  const pointers = React.useRef(new Map<number, Point>())
  const gesture = React.useRef({
    pinchGap: 0,
    pinchScale: 1,
    moved: 0,
    startX: 0,
    lastTap: 0,
    tapAt: { x: 0, y: 0 },
  })
  const [failed, setFailed] = React.useState(false)

  const apply = React.useCallback(() => {
    const el = img.current
    const b = box.current
    if (!el || !b) return
    const v = view.current
    const maxX = Math.max(0, (b.clientWidth * v.scale - b.clientWidth) / 2)
    const maxY = Math.max(0, (b.clientHeight * v.scale - b.clientHeight) / 2)
    v.x = clamp(v.x, -maxX, maxX)
    v.y = clamp(v.y, -maxY, maxY)
    el.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`
  }, [])

  const zoomTo = (scale: number, at?: Point) => {
    const b = box.current
    const v = view.current
    const next = clamp(scale, 1, MAX_SCALE)
    if (b && at) {
      const r = b.getBoundingClientRect()
      const px = at.x - r.left - r.width / 2
      const py = at.y - r.top - r.height / 2
      v.x = px - ((px - v.x) / v.scale) * next
      v.y = py - ((py - v.y) / v.scale) * next
    }
    v.scale = next
    if (next === 1) {
      v.x = 0
      v.y = 0
    }
    apply()
  }

  const down = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      g.pinchGap = gap(a, b)
      g.pinchScale = view.current.scale
    } else {
      g.moved = 0
      g.startX = e.clientX
    }
  }

  const move = (e: React.PointerEvent) => {
    const p = pointers.current.get(e.pointerId)
    if (!p) return
    const g = gesture.current
    const v = view.current
    if (pointers.current.size === 2) {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const [a, b] = [...pointers.current.values()]
      if (g.pinchGap > 0) {
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        zoomTo(g.pinchScale * (gap(a, b) / g.pinchGap), mid)
      }
      g.moved = 99
      return
    }
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    g.moved += Math.abs(dx) + Math.abs(dy)
    if (v.scale > 1) {
      v.x += dx
      v.y += dy
      apply()
    }
  }

  const up = (e: React.PointerEvent) => {
    const g = gesture.current
    const had = pointers.current.has(e.pointerId)
    pointers.current.delete(e.pointerId)
    if (!had) return
    if (pointers.current.size === 1) {
      g.pinchGap = 0
      return
    }
    if (pointers.current.size > 0) return
    if (g.moved < 10) {
      const now = Date.now()
      const near = gap(g.tapAt, { x: e.clientX, y: e.clientY }) < 40
      if (now - g.lastTap < DOUBLE_TAP_MS && near) {
        g.lastTap = 0
        zoomTo(view.current.scale > 1 ? 1 : 2.5, { x: e.clientX, y: e.clientY })
      } else {
        g.lastTap = now
        g.tapAt = { x: e.clientX, y: e.clientY }
      }
      return
    }
    const dx = e.clientX - g.startX
    if (view.current.scale === 1 && Math.abs(dx) > SWIPE_PX && onSwipe)
      onSwipe(dx < 0 ? 1 : -1)
  }

  React.useEffect(() => {
    const b = box.current
    if (!b) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      zoomTo(view.current.scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), {
        x: e.clientX,
        y: e.clientY,
      })
    }
    b.addEventListener("wheel", wheel, { passive: false })
    return () => b.removeEventListener("wheel", wheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div
      ref={box}
      className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden select-none"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {failed ? (
        <p className="px-6 text-center text-sm text-white/80">
          This picture couldn&apos;t be loaded.
        </p>
      ) : (
        <img
          ref={img}
          src={src}
          alt={alt}
          draggable={false}
          onError={() => setFailed(true)}
          className="max-h-full max-w-full object-contain will-change-transform"
        />
      )}
    </div>
  )
}
