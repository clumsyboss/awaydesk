import * as React from "react"
import { createPortal } from "react-dom"

import { printableOf } from "@/core/export"
import { render } from "@/core/md"
import type { ChatEvent } from "@/core/types"

function WholeChat({ markdown }: { markdown: string }) {
  const ref = React.useRef<HTMLElement>(null)
  React.useLayoutEffect(() => {
    ref.current?.replaceChildren(render(markdown))
  }, [markdown])
  return <article ref={ref} className="print-chat print-md" />
}

function LoadedPart({
  title,
  subtitle,
  events,
}: {
  title: string
  subtitle: string
  events: ChatEvent[]
}) {
  const items = React.useMemo(() => printableOf(events), [events])
  return (
    <article className="print-chat">
      <h1>{title}</h1>
      <p className="print-sub">{subtitle}</p>
      <p className="print-sub">
        Only the part of this chat that is on the phone is printed. The PC
        could not be asked for the rest.
      </p>
      {items.map((item, i) =>
        item.kind === "step" ? (
          <p key={i} className="print-step">
            {item.text}
          </p>
        ) : (
          <section key={i} className={"print-" + item.kind}>
            <h2>{item.kind === "user" ? "You" : "Claude"}</h2>
            {item.text && <p className="print-text">{item.text}</p>}
            {item.images > 0 && <p className="print-step">[image]</p>}
          </section>
        )
      )}
    </article>
  )
}

export function PrintView({
  title,
  subtitle,
  events,
  markdown,
  onDone,
  autoPrint = true,
}: {
  title: string
  subtitle: string
  events: ChatEvent[]
  markdown: string | null
  onDone: () => void
  autoPrint?: boolean
}) {
  React.useEffect(() => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      onDone()
    }
    window.addEventListener("afterprint", finish)
    const frame = autoPrint
      ? requestAnimationFrame(() =>
          requestAnimationFrame(() => window.print())
        )
      : 0
    const safety = setTimeout(finish, 120000)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(safety)
      window.removeEventListener("afterprint", finish)
    }
  }, [onDone, autoPrint])

  const root = document.getElementById("print-root")
  if (!root) return null
  return createPortal(
    markdown !== null ? (
      <WholeChat markdown={markdown} />
    ) : (
      <LoadedPart title={title} subtitle={subtitle} events={events} />
    ),
    root
  )
}
