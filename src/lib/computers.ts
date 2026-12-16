import { useEffect, useState } from "react";

import { api } from "@/state/store";
import type { ComputersView, WireComputer } from "../../shared/computers";

export function useComputers(pollMs?: number): [WireComputer[] | null, (computers: WireComputer[]) => void] {
  const [computers, setComputers] = useState<WireComputer[] | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void api<ComputersView>("/api/computers", { background: true }).then((view) => { if (live) setComputers(view.computers); }, () => {});
    read();
    const timer = pollMs ? setInterval(read, pollMs) : undefined;
    return () => { live = false; clearInterval(timer); };
  }, [pollMs]);
  return [computers, setComputers];
}
