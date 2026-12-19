import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Resvg } from "@resvg/resvg-js";
// @ts-expect-error plain Node ESM script with no .d.ts
import { markPath, svg } from "../../build/logo.mjs";

const ROOT = new URL("../../", import.meta.url);

describe("Android notification monochrome icon", () => {
  it("draws the tako solid with its eyes cut out, inside the 24dp viewport", () => {
    const pathData = markPath({ cx: 9, cy: 9, width: 16 });
    const scale = 8;
    const rendered = new Resvg(svg(18, 18, `<path fill="#ffffff" d="${pathData}"/>`), { fitTo: { mode: "width", value: 18 * scale } }).render();
    const alphaAt = (x: number, y: number) => rendered.pixels[(Math.round(y * scale) * rendered.width + Math.round(x * scale)) * 4 + 3];
    expect(alphaAt(9, 12), "body").toBe(255);
    expect(alphaAt(9 - 2.5, 7.5), "left eye").toBe(0);
    expect(alphaAt(9 + 2.5, 7.5), "right eye").toBe(0);
    for (let i = 0; i < 18 * scale; i++) {
      expect(alphaAt(i / scale, 0), "top edge").toBe(0);
      expect(alphaAt(0, i / scale), "left edge").toBe(0);
    }
  });

  it("ships a white monochrome vector drawable wired in AndroidManifest.xml", () => {
    const manifest = readFileSync(new URL("apps/mobile/android/app/src/main/AndroidManifest.xml", ROOT), "utf8");
    expect(manifest).toMatch(
      /android:name="com\.google\.firebase\.messaging\.default_notification_icon"\s+android:resource="@drawable\/ic_stat_duskbot"/,
    );

    const drawable = readFileSync(new URL("apps/mobile/android/app/src/main/res/drawable/ic_stat_duskbot.xml", ROOT), "utf8");
    expect(drawable).toContain('android:width="24dp"');
    expect(drawable).toContain('android:height="24dp"');
    expect(drawable).toContain('android:fillColor="#FFFFFFFF"');
    expect(drawable).toContain(`android:pathData="${markPath({ cx: 9, cy: 9, width: 16 })}"`);
  });
});
