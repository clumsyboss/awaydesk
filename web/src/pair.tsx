import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import { PairScreen } from "@/components/pair-screen"
import { followSystemTheme } from "@/lib/theme"

followSystemTheme()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PairScreen />
  </StrictMode>
)
