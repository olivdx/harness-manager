import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ApiError, ApiUnreachableError } from "@/lib/api";
import { ApiNotice } from "./ApiNotice";

describe("ApiNotice", () => {
  it("says the API is unreachable, with its URL", () => {
    render(<ApiNotice error={new ApiUnreachableError("http://127.0.0.1:4000/repos/r1")} />);
    expect(screen.getByRole("status")).toHaveTextContent("API unreachable at http://127.0.0.1:4000/repos/r1");
    expect(screen.getByText("http://127.0.0.1:4000/repos/r1")).toHaveClass("font-mono");
  });

  it("shows any other API error with its status and message", () => {
    render(<ApiNotice error={new ApiError(503, "http://127.0.0.1:4000/repos", "database unavailable")} />);
    expect(screen.getByRole("status")).toHaveTextContent("API error 503: database unavailable");
    expect(screen.getByRole("status")).not.toHaveTextContent("unreachable");
  });
});
