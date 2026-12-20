import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import { PairScreen } from "@/components/pair-screen"
import { followSystemTheme } from "@/lib/theme"

followSystemTheme()

const root = createRoot(document.getElementById("root")!)

async function startApp() {
  root.unmount()
  document.title = "Awaydesk"
  if (!document.getElementById("print-root")) {
    const print = document.createElement("div")
    print.id = "print-root"
    document.body.append(print)
  }
  await import("./main")
}

root.render(
  <StrictMode>
    <PairScreen onSignedIn={startApp} />
  </StrictMode>
)
