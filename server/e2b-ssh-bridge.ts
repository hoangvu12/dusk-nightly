import { readFileSync } from "node:fs";
import WebSocket, { createWebSocketStream } from "ws";

import type { SandboxAddress } from "./e2b-api.ts";

const fail = (message: string) => {
  process.stderr.write(`E2B SSH bridge: ${message}\n`);
  process.exit(1);
};

const { url, headers } = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as SandboxAddress;
const socket = new WebSocket(url, { headers, perMessageDeflate: false });
socket.on("unexpected-response", (_request, response) => fail(`the sandbox answered HTTP ${response.statusCode}`));
const stream = createWebSocketStream(socket);
stream.on("error", (error) => fail(error.message));
stream.on("close", () => process.exit(0));
process.stdin.pipe(stream).pipe(process.stdout);
