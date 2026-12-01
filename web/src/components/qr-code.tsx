import * as React from "react"

import { makeQr, qrPath, qrViewSize } from "@/core/qr"

export function QrCode({
  text,
  label,
  className,
}: {
  text: string
  label: string
  className?: string
}) {
  const qr = React.useMemo(() => makeQr(text), [text])
  const side = qrViewSize(qr)
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${side} ${side}`}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width={side} height={side} fill="#ffffff" />
      <path d={qrPath(qr)} fill="#000000" />
    </svg>
  )
}
