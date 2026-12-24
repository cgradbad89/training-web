import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guards the text contrast fixed in TW-03B-12A. Colors are read from the real
 * stylesheets, so lightening a token or darkening a surface fails here.
 */

type Rgb = [number, number, number];
type Mode = "light" | "dark";
type Tokens = Record<Mode, Map<string, string>>;

interface TextPairing {
  name: string;
  mode: Mode;
  foreground: string;
  /** A token, or "<fill token> <percent>% over <surface token>" for a tint. */
  background: string;
  minimum: 4.5 | 3;
}

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");
const globalsCss = read("src/app/globals.css");
const shellCss = read("src/components/ui/redesign/reporting.module.css");
const detailCss = read("src/components/detail/detail.module.css");

/** Text between the braces of the first block that opens with `opener`. */
function blockAfter(css: string, opener: string): string {
  const start = css.indexOf(opener);
  if (start < 0) throw new Error(`Block not found: ${opener}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}" && (depth -= 1) === 0) return css.slice(open + 1, i);
  }
  throw new Error(`Block not closed: ${opener}`);
}

function declarations(block: string): [string, string][] {
  const plain = block.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...plain.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]);
}

/** globals.css tokens, with the application shell's overrides applied on top. */
function readTokens(): Tokens {
  const light = new Map(declarations(blockAfter(globalsCss, ":root {")));
  const darkMedia = blockAfter(globalsCss, "@media (prefers-color-scheme: dark)");
  const dark = new Map([...light, ...declarations(blockAfter(darkMedia, ":root {"))]);
  const shell = [
    ...declarations(blockAfter(shellCss, ".surface {")),
    ...declarations(blockAfter(shellCss, ".surface[data-application] {")),
  ];
  for (const [name, value] of shell) {
    const pair = /^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/.exec(value);
    light.set(name, pair ? pair[1] : value);
    dark.set(name, pair ? pair[2] : value);
  }
  return { light, dark };
}

function parseHex(value: string): Rgb {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) throw new Error(`Unsupported color format: ${value}`);
  const hex = match[1].length === 3 ? [...match[1]].map((c) => c + c).join("") : match[1];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function resolveColor(tokens: Tokens, mode: Mode, value: string): Rgb {
  if (value.startsWith("#")) return parseHex(value);
  const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1] ?? value;
  const next = tokens[mode].get(name);
  if (next === undefined) throw new Error(`Unknown color token "${name}" in ${mode} mode`);
  return resolveColor(tokens, mode, next);
}

function resolveBackground(tokens: Tokens, mode: Mode, value: string): Rgb {
  const tint = /^(\S+) (\d+)% over (\S+)$/.exec(value);
  if (!tint) return resolveColor(tokens, mode, value);
  const fill = resolveColor(tokens, mode, tint[1]);
  const base = resolveColor(tokens, mode, tint[3]);
  const alpha = Number(tint[2]) / 100;
  return fill.map((channel, i) => Math.round(channel * alpha + base[i] * (1 - alpha))) as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foregroundRgb: [number, number, number], backgroundRgb: [number, number, number]): number {
  const [a, b] = [luminance(foregroundRgb), luminance(backgroundRgb)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function failures(tokens: Tokens, pairings: TextPairing[]): string[] {
  return pairings.flatMap(({ name, mode, foreground, background, minimum }) => {
    const ratio = contrastRatio(resolveColor(tokens, mode, foreground), resolveBackground(tokens, mode, background));
    return ratio >= minimum ? [] : [`${mode} ${name}: ${ratio.toFixed(2)} is below ${minimum}`];
  });
}

const CARD = "--color-card-raw";
const PAGE = "--color-surface-raw";
const tones = ["success", "warning", "danger"] as const;
const modes: Mode[] = ["light", "dark"];

/** Tint strengths in use for each tone; 20% is the Runs shoe button on hover. */
const tints = { success: [5, 10, 15, 20], warning: [5, 10, 15], danger: [5, 10, 15] };

const plainText: TextPairing[] = modes.flatMap((mode) => tones.flatMap((tone) => [CARD, PAGE].map((surface) => ({
  name: `${tone} text on ${surface}`, mode, foreground: `--color-${tone}-ink-raw`, background: surface, minimum: 4.5 as const,
}))));

const chips: TextPairing[] = modes.flatMap((mode) => tones.flatMap((tone) => tints[tone].flatMap((tint) => [CARD, PAGE].map((surface) => ({
  name: `${tone} chip, ${tint}% on ${surface}`, mode, foreground: `--color-${tone}-ink-raw`,
  background: `--color-${tone}-raw ${tint}% over ${surface}`, minimum: 4.5 as const,
})))));

const darkButtons: TextPairing[] = ["--color-primary-raw", `--color-primary-raw 90% over ${CARD}`].map((background) => ({
  name: `primary button label on ${background}`, mode: "dark", foreground: "--tw-card", background, minimum: 4.5,
}));

const lightButtons: TextPairing[] = [{
  name: "white primary button label", mode: "light", foreground: "#ffffff", background: "--color-primary-raw", minimum: 4.5,
}];

describe("text contrast (TW-03B-12A)", () => {
  const tokens = readTokens();

  it("keeps green, amber and red text at 4.5:1 on cards and the page", () => {
    expect(failures(tokens, plainText)).toEqual([]);
  });

  it("keeps chip text at 4.5:1 on every tint in use", () => {
    expect(failures(tokens, chips)).toEqual([]);
  });

  it("keeps primary button labels at 4.5:1 in both modes, including hover", () => {
    expect(failures(tokens, [...lightButtons, ...darkButtons])).toEqual([]);
  });

  it("points the text utilities, and only those, at the text colors", () => {
    const theme = new Map(declarations(blockAfter(globalsCss, "@theme inline")));
    for (const tone of tones) {
      expect(theme.get(`--text-color-${tone}`)).toBe(`var(--color-${tone}-ink-raw)`);
      expect(theme.get(`--color-${tone}`)).toBe(`var(--color-${tone}-raw)`);
    }
  });

  it("changes the primary button label in dark mode only", () => {
    const label = "color: var(--tw-card, #ffffff);";
    const rules: [string, string][] = [[globalsCss, "button.bg-primary.text-white {"], [detailCss, ".btnPrimary {"]];
    for (const [css, selector] of rules) {
      const dark = blockAfter(css, "@media (prefers-color-scheme: dark)");
      expect(blockAfter(dark, selector)).toContain(label);
      expect(css.replace(dark, "")).not.toContain(label);
    }
    expect(blockAfter(detailCss, ".btnPrimary {")).toContain("color: #ffffff;");
  });

  it("reads the color formats the tokens use and rejects others", () => {
    expect(parseHex("#fff")).toEqual([255, 255, 255]);
    expect(parseHex("#127035")).toEqual([18, 112, 53]);
    expect(resolveColor(tokens, "light", CARD)).toEqual([255, 255, 255]); // var() to light-dark()
    expect(resolveColor(tokens, "dark", CARD)).toEqual([25, 38, 59]);
    expect(() => parseHex("oklch(0.6 0.2 25)")).toThrow("Unsupported color format: oklch(0.6 0.2 25)");
  });

  it("computes the WCAG ratio and reports a pairing that is too weak", () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(failures(tokens, [{
      name: "old green chip", mode: "light", foreground: "--color-success-raw",
      background: `--color-success-raw 10% over ${CARD}`, minimum: 4.5,
    }])).toEqual(["light old green chip: 2.96 is below 4.5"]);
  });

  it("names an unknown token instead of passing silently", () => {
    expect(() => failures(tokens, [{
      name: "typo", mode: "dark", foreground: "--color-succes-ink-raw", background: CARD, minimum: 4.5,
    }])).toThrow('Unknown color token "--color-succes-ink-raw" in dark mode');
  });
});
