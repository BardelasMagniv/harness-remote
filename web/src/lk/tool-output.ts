import { createContext } from "react"
import type { MessagePart } from "../types"

type LoadToolPart = (source: NonNullable<MessagePart["lkSource"]>) => Promise<MessagePart>
export const LkToolOutput = createContext<LoadToolPart | null>(null)
