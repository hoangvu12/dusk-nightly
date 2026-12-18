import { registerHooks } from "node:module";

const fake = process.env.DUSK_E2B_API_URL ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(fake)) throw new Error("The E2B endpoint seam requires a loopback fake");
const sandboxes = new URL("../e2b-sandboxes.ts", import.meta.url).href;
const anchor = "const endpoints = options.endpoints ?? { apiUrl: E2B_API_URL };";
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url !== sandboxes) return result;
    const source = String(result.source);
    if (source.split(anchor).length !== 2) throw new Error("E2B endpoint seam changed");
    return { ...result, source: source.replace(anchor, `const endpoints = options.endpoints ?? { apiUrl: ${JSON.stringify(fake)}, sandboxUrl: ${JSON.stringify(fake)} };`) };
  },
});
