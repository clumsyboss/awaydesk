import { hub } from "./hub"
import { createScm } from "./scm-store"

export const scm = createScm(hub.git)
