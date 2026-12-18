import { createServer, type RequestListener, type Server, type ServerOptions } from "node:http";

export interface TailnetListener {
  follow(address: string): void;
  url(): string | null;
  close(): void;
}

export function tailnetListener(label: string, port: number, serve: RequestListener, options: ServerOptions = {}): TailnetListener {
  let listener: Server | null = null;
  let boundAddress: string | null = null;
  let lastBindError = "";
  return {
    follow(address) {
      if (boundAddress === address) return;
      listener?.close();
      boundAddress = address;
      const next = createServer(options, serve);
      listener = next;
      next.on("error", (error) => {
        if (listener !== next) return;
        listener = null;
        boundAddress = null;
        if (error.message !== lastBindError) console.warn(`${label}: cannot listen on ${address}:${port}: ${error.message}`);
        lastBindError = error.message;
      });
      next.listen(port, address, () => {
        lastBindError = "";
        console.log(`${label} on http://${address}:${port}`);
      });
    },
    url: () => (listener?.listening ? `http://${boundAddress}:${port}` : null),
    close: () => listener?.close(),
  };
}
