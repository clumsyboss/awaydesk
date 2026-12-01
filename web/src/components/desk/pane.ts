import * as React from "react"

export const PaneContext = React.createContext<{ canBack: boolean } | null>(
  null
)

export const usePane = () => React.useContext(PaneContext)
