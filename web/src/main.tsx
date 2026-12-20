import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import "./print.css"
import { App } from "@/components/app"
import { hub } from "@/core/hub"
import { addressHoldsTicket } from "@/core/pairing"
import { registerWorker } from "@/core/push"
import { watchSignIn } from "@/core/sign-in-copy"
import { followSystemTheme } from "@/lib/theme"

if (addressHoldsTicket(location.hash))
  history.replaceState(null, "", location.pathname + location.search)
followSystemTheme()
registerWorker()
watchSignIn()
hub.connect()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
