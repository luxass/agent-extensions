import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";

import { createComponent } from "../src/component.ts";
import type { Panel } from "../src/spec.ts";

const spec: Panel = { marks: [{ type: "bar", y: [1, 3, 2] }] };

it("a component takes one panel, never a dashboard or invalid series", async () => {
  await expect(createComponent({ panels: [spec] } as unknown as Panel)).rejects.toThrow(
    /one chart/,
  );
  await expect(createComponent({ ...spec, x: ["one"] })).rejects.toThrow(/marks/);
  await expect(createComponent(spec, { signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("embed one complete image, cache and resize it, and release it on abort", async (t) => {
  const saved = getCapabilities();
  t.onTestFinished(() => setCapabilities(saved));
  setCapabilities({ ...saved, images: "kitty" });
  const controller = new AbortController();
  const requestRender = vi.fn();
  const component = await createComponent(spec, { signal: controller.signal, requestRender });
  const first = component.render(70, 12);
  expect(first.length > 0 && first.length <= 12).toBeTruthy();
  expect(first[0]!).toContain("\x1b_G");
  expect(first).toBe(component.render(70, 12));
  expect(first).not.toBe(component.render(50, 9));
  expect(component.handleInput("\r")).toBe(true);
  expect(component.handleInput("x")).toBe(false);
  expect(first).not.toStrictEqual(component.render(70, 12));
  expect(component.handleInput("\x1b")).toBe(true);
  expect(requestRender).toHaveBeenCalledTimes(2);
  const old = component.render(70, 12);
  component.invalidate();
  expect(component.render(70, 12)).not.toBe(old);
  setCapabilities({ ...saved, images: "iterm2" });
  expect(component.render(70, 12).at(-1)!).toMatch(/1337;File=/);
  setCapabilities({ ...saved, images: null });
  expect(component.render(70, 12)).toStrictEqual([]);
  setCapabilities({ ...saved, images: "kitty" });
  expect(component.render(70, 0)).toStrictEqual([]);
  controller.abort();
  expect(component.render(70, 12)).toStrictEqual([]);
  component.dispose();
});
