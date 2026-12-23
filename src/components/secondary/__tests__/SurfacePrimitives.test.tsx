import { afterEach, describe, expect, it } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CardHeading, Chip, SurfaceHeader, Tile, TileGrid, iconButtonClass, segmentButtonClass, selectClass } from "../SurfacePrimitives";
import { CoachContextNotice } from "@/components/CoachContextNotice";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function render(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("secondary surface primitives", () => {
  it("renders a single page heading with optional subtitle and action", () => {
    render(<SurfaceHeader title="Shoes" subtitle="Lifetime mileage" action={<button type="button">Add Shoe</button>} />);
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Shoes");
    expect(container.textContent).toContain("Lifetime mileage");
    expect(container.querySelector("button")?.textContent).toBe("Add Shoe");
  });

  it("renders tiles and chips as plain text without interactive roles", () => {
    render(<><Tile label="Runs" value={7} sub="this year" tone="success" /><Chip tone="neutral">Retired</Chip></>);
    expect(container.textContent).toBe("Runs7this yearRetired");
    expect(container.querySelector("button, a, [role]")).toBeNull();
  });

  it("keeps 44px touch targets for segment and icon buttons", () => {
    expect(segmentButtonClass).toContain("min-h-11");
    expect(iconButtonClass).toContain("size-11");
  });

  it("draws its own select chevron so WebKit honours the 44px height (TW-03B-10)", () => {
    expect(selectClass).toContain("min-h-11");
    expect(selectClass).toContain("appearance-none");
    expect(selectClass).toContain("forced-colors:appearance-auto");
  });

  it("reflows card headings by their own width instead of splitting the title (TW-03B-10)", () => {
    render(
      <CardHeading icon={<span data-icon="" />} actions={<button type="button" aria-label="Edit">E</button>}>
        <h3>Fixture Harbor Half</h3>
      </CardHeading>,
    );
    const shell = container.firstElementChild as HTMLElement;
    expect(shell.className).toContain("@container");
    const [icon, title, actions] = Array.from(shell.firstElementChild!.children) as HTMLElement[];
    expect(icon.querySelector("[data-icon]")).toBeTruthy();
    expect(icon.className).toContain("hidden");
    expect(icon.className).toContain("@min-[13rem]:block");
    // Narrow: the title takes the full second row; wide: it sits between icon and actions.
    expect(title.className).toContain("[grid-area:2/1/3/4]");
    expect(title.className).toContain("@min-[18rem]:[grid-area:1/2]");
    expect(title.textContent).toBe("Fixture Harbor Half");
    expect(actions.querySelector('button[aria-label="Edit"]')).toBeTruthy();
    expect(container.innerHTML).not.toContain("overflow-wrap:anywhere");
  });

  it("renders a heading without icon or actions as plain content", () => {
    render(<CardHeading><h3>Title</h3></CardHeading>);
    expect(container.firstElementChild?.className).toBe("min-w-0");
  });

  it("steps tile grids from one column by container width", () => {
    render(<TileGrid columns={4}><Tile label="A" value={1} /><Tile label="B" value={2} /></TileGrid>);
    const grid = container.firstElementChild!.firstElementChild as HTMLElement;
    expect(container.firstElementChild?.className).toContain("@container");
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("@min-[15rem]:grid-cols-2");
    expect(grid.className).toContain("@min-[30rem]:grid-cols-4");
    expect(grid.textContent).toBe("A1B2");
  });
});

describe("Coach context notice", () => {
  it("describes only the eligible automatic context and the exclusions", () => {
    render(<CoachContextNotice />);
    const text = container.textContent ?? "";
    expect(text).toContain("Your question is sent through AI Gateway when you ask Coach.");
    expect(text).toContain("active running plan’s week and scheduled distance, and the goal race’s date, distance and target pace.");
    expect(text).toContain("Recorded activities, health measurements, predictions and Garmin data are excluded from automatic context.");
    expect(text).not.toMatch(/HRV|recovery|readiness/i);
  });
});
