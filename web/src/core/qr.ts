import { encode } from "uqr"

export const QR_MARGIN = 4

export type Qr = {
  size: number
  modules: boolean[][]
}

export function makeQr(text: string): Qr {
  const { data, size } = encode(text, { ecc: "M", border: 0 })
  return { size, modules: data }
}

export function qrPath(qr: Qr, margin = QR_MARGIN): string {
  const parts: string[] = []
  qr.modules.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      if (!row[x]) {
        x++
        continue
      }
      let end = x
      while (end < row.length && row[end]) end++
      parts.push(`M${x + margin} ${y + margin}h${end - x}v1h${x - end}z`)
      x = end
    }
  })
  return parts.join("")
}

export function qrViewSize(qr: Qr, margin = QR_MARGIN): number {
  return qr.size + margin * 2
}
