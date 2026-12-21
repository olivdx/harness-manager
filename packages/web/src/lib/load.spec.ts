import { describe, it, expect, vi, afterEach } from "vitest";
import { notFound } from "next/navigation";
import { ApiError, ApiUnreachableError } from "./api";
import { isApiProblem, load } from "./load";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

afterEach(() => vi.clearAllMocks());

describe("load", () => {
  it("returns the value when every call succeeds", async () => {
    await expect(load(Promise.resolve([1, 2]))).resolves.toEqual([1, 2]);
  });

  it("returns an unreachable API as a value, for the inline notice", async () => {
    const e = new ApiUnreachableError("http://127.0.0.1:4000/repos");
    const got = await load(Promise.reject(e));
    expect(got).toBe(e);
    expect(isApiProblem(got)).toBe(true);
  });

  it("returns a non-404 API error as a value", async () => {
    const e = new ApiError(503, "http://127.0.0.1:4000/repos", "database unavailable");
    await expect(load(Promise.reject(e))).resolves.toBe(e);
    expect(notFound).not.toHaveBeenCalled();
  });

  it("turns a 404 into notFound() by default", async () => {
    await expect(load(Promise.reject(new ApiError(404, "u", "repo not found")))).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledOnce();
  });

  it("returns a 404 as a value when notFoundOn404 is false", async () => {
    const e = new ApiError(404, "u", "Not Found");
    await expect(load(Promise.reject(e), { notFoundOn404: false })).resolves.toBe(e);
    expect(notFound).not.toHaveBeenCalled();
  });

  it("rethrows anything that is not an API problem", async () => {
    await expect(load(Promise.reject(new TypeError("bug")))).rejects.toThrow("bug");
    expect(isApiProblem(new TypeError("bug"))).toBe(false);
  });
});
