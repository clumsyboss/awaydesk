import logo from "@/assets/logo.png"
import { Benday } from "@/components/ui/benday"
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace"

const BAKE = { grid: 16, gamma: 0.5 }

export function ActivityLine({ text }: { text: string }) {
  return (
    <Trace aria-live="polite">
      <TraceLine status="running">
        <TraceIcon className="h-6 w-6">
          <Benday
            src={logo}
            bake={BAKE}
            preset="shimmer"
            size={24}
            dotScale={0.95}
            weight={0}
            className="text-foreground"
          />
        </TraceIcon>
        <TraceTitle className="[--shimmer-duration:2.4s]">{text}…</TraceTitle>
      </TraceLine>
    </Trace>
  )
}
