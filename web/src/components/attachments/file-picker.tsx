import * as React from "react"

export function useFilePicker(onPick: (files: File[]) => void) {
  const ref = React.useRef<HTMLInputElement>(null)
  const open = React.useCallback(() => ref.current?.click(), [])
  const input = (
    <input
      ref={ref}
      type="file"
      multiple
      hidden
      onChange={(e) => {
        onPick([...(e.target.files ?? [])])
        e.target.value = ""
      }}
    />
  )
  return { input, open }
}
