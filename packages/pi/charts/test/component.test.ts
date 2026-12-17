import assert from "node:assert/strict";
import { test } from "node:test";

import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";

import { createComponent } from "../src/component.ts";
import type { Panel } from "../src/spec.ts";

const spec: Panel = { marks: [{ type: "bar", y: [1, 3, 2] }] };

test("a component takes one panel, never a dashboard or invalid series", async () => {
  await assert.rejects(createComponent({ panels: [spec] } as unknown as Panel), /one chart/);
  await assert.rejects(createComponent({ ...spec, x: ["one"] }), /marks/);
  await assert.rejects(createComponent(spec, { signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
});

test("embed one complete image, cache and resize it, and release it on abort", async (t) => {
  const saved = getCapabilities();
  t.after(() => setCapabilities(saved));
  setCapabilities({ ...saved, images: "kitty" });
  const controller = new AbortController();
  const requestRender = t.mock.fn();
  const component = await createComponent(spec, { signal: controller.signal, requestRender });
  const first = component.render(70, 12);
  assert.ok(first.length > 0 && first.length <= 12);
  assert.ok(first[0]!.includes("\x1b_G"));
  assert.equal(first, component.render(70, 12));
  assert.notEqual(first, component.render(50, 9));
  assert.equal(component.handleInput("\r"), true);
  assert.equal(component.handleInput("x"), false);
  assert.notDeepEqual(first, component.render(70, 12));
  assert.equal(component.handleInput("\x1b"), true);
  assert.equal(requestRender.mock.callCount(), 2);
  const old = component.render(70, 12);
  component.invalidate();
  assert.notEqual(component.render(70, 12), old);
  setCapabilities({ ...saved, images: "iterm2" });
  assert.match(component.render(70, 12).at(-1)!, /1337;File=/);
  setCapabilities({ ...saved, images: null });
  assert.deepEqual(component.render(70, 12), []);
  setCapabilities({ ...saved, images: "kitty" });
  assert.deepEqual(component.render(70, 0), []);
  controller.abort();
  assert.deepEqual(component.render(70, 12), []);
  component.dispose();
});
