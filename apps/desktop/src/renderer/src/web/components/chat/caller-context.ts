import { createContext, useContext } from "react";
import type { Caller } from "@/lib/api";

export const CallerContext = createContext<Caller>(null);

export function useCaller(): Caller {
  return useContext(CallerContext);
}
