// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import AdminPreview from "./AdminPreview";
import { createAdminPreviewApi } from "./admin-preview-api";

afterEach(() => {cleanup();vi.unstubAllGlobals();});
it("uses the real admin UI with simulated login and no network, and resets on logout", async () => {
  const fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
  render(<MemoryRouter><AdminPreview/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("演示用户名"),{target:{value:"preview-admin"}});
  fireEvent.change(screen.getByLabelText("演示密码"),{target:{value:"wrong"}});
  fireEvent.click(screen.getByRole("button",{name:"登录演示"}));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("演示密码"),{target:{value:"preview-only"}});
  fireEvent.click(screen.getByRole("button",{name:"登录演示"}));
  expect(await screen.findByRole("table",{name:"成员与额度"})).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"生成队列"}));
  expect((await screen.findAllByText("demo-researcher")).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button",{name:"退出演示"}));
  expect(screen.getByRole("button",{name:"登录演示"})).toBeTruthy();
  expect(fetcher).not.toHaveBeenCalled();
});
it("isolates edits, rejects unsupported calls and protects the last simulated admin", async () => {
  const fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
  const a=createAdminPreviewApi().client,b=createAdminPreviewApi().client;
  await a.updateMember("demo-reader",{daily_generation_limit:20});
  expect((await a.members()).items[1].daily_generation_limit).toBe(20);
  expect((await b.members()).items[1].daily_generation_limit).toBe(10);
  await expect(a.updateMember("demo-admin",{status:"disabled"})).rejects.toThrow();
  await expect(a.resolveMember("someone")).rejects.toThrow();
  await expect(a.session()).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
