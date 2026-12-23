import { describe, expect, it } from "vitest";

import { openWithPassword, sealWithPassword } from "./password-box";

describe("password box", () => {
  it("opens with the same password only", async () => {
    const sealed = await sealWithPassword("ពាក្យសម្ងាត់ hunter2", "correct horse");
    expect(sealed).not.toContain("hunter2");
    expect(await openWithPassword(sealed, "correct horse")).toBe("ពាក្យសម្ងាត់ hunter2");
    expect(await openWithPassword(sealed, "wrong horse")).toBeNull();
  });

  it("refuses text that was changed or is not its own", async () => {
    const parts = (await sealWithPassword("hunter2", "correct horse")).split(":");
    parts[4] = Buffer.from("changed").toString("base64");
    expect(await openWithPassword(parts.join(":"), "correct horse")).toBeNull();
    expect(await openWithPassword("nonsense", "correct horse")).toBeNull();
  });
});
