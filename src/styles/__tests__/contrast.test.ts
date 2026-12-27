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

/*
 * TW-03B-12B. Each test reads the token or class the source really uses, so
 * going back to the old color changes the computed ratio and fails here.
 */

const personalCss = read("src/components/insights/personal.module.css");
const healthCss = read("src/app/(app)/health/health.module.css");
const planCss = read("src/app/(app)/plan-insights/plan.module.css");
const tailwindTheme = read("node_modules/tailwindcss/theme.css");

/** globals.css only: theme aliases such as var(--color-primary) resolve at :root. */
function readRootTokens(): Tokens {
  const light = new Map(declarations(blockAfter(globalsCss, ":root {")));
  const darkMedia = blockAfter(globalsCss, "@media (prefers-color-scheme: dark)");
  return { light, dark: new Map([...light, ...declarations(blockAfter(darkMedia, ":root {"))]) };
}

function capture(source: string, pattern: RegExp): string[] {
  const match = pattern.exec(source);
  if (!match) throw new Error(`Pattern not found: ${pattern}`);
  return match.slice(1);
}

const mix = (fill: Rgb, base: Rgb, alpha: number): Rgb =>
  fill.map((channel, i) => Math.round(channel * alpha + base[i] * (1 - alpha))) as Rgb;

/** Tailwind ships its palette as oklch; convert to the sRGB the browser paints. */
function palette(name: string): Rgb {
  const [l, c, h] = capture(tailwindTheme, new RegExp(`--color-${name}: oklch\\(([\\d.]+)% ([\\d.]+) ([\\d.]+)\\)`)).map(Number);
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const [x, y, z] = [
    (l / 100 + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    (l / 100 - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    (l / 100 - 0.0894841775 * a - 1.291485548 * b) ** 3,
  ];
  return [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ].map((v) => {
    const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(255 * Math.min(1, Math.max(0, s)));
  }) as Rgb;
}

const WHITE: Rgb = [255, 255, 255];

describe("remaining contrast failures (TW-03B-12B)", () => {
  const tokens = readTokens();
  const root = readRootTokens();

  /** A CSS color value: "--color-x-raw" resolves in place, "--color-x" at :root. */
  const styled = (mode: Mode, name: string): Rgb =>
    name.startsWith("--color-") && !name.endsWith("-raw")
      ? resolveColor(root, mode, `${name}-raw`)
      : resolveColor(tokens, mode, name);

  const ruleColor = (css: string, opener: string) =>
    capture(blockAfter(css, opener), /(?<![-\w])color:\s*var\((--[\w-]+)\)/)[0];

  const darkRule = (css: string, opener: string) =>
    blockAfter(blockAfter(css, "@media (prefers-color-scheme: dark)"), opener);

  function expectRatios(checks: [string, Rgb, Rgb, number?][]) {
    expect(checks.flatMap(([name, foreground, background, minimum = 4.5]) => {
      const ratio = contrastRatio(foreground, background);
      return ratio >= minimum ? [] : [`${name}: ${ratio.toFixed(2)} is below ${minimum}`];
    })).toEqual([]);
  }

  it("keeps blue link and heading text at 4.5:1 on insight and health pages", () => {
    const rules: [string, string][] = [
      [personalCss, ".page summary {"], [personalCss, ".page .control:hover {"], [personalCss, ".table a,.link {"],
      [personalCss, ".bars button[aria-pressed=true] {"], [personalCss, ".segment button[aria-pressed=true] {"],
      [healthCss, ".health summary {"], [healthCss, ".controls :is(button,a) {"], [healthCss, ".notice button {"],
    ];
    expectRatios(modes.flatMap((mode) => {
      const card = resolveColor(tokens, mode, CARD);
      const page = resolveColor(tokens, mode, PAGE);
      const tinted = mix(styled(mode, "--color-primary"), card, 0.1);
      const text = rules.flatMap(([css, opener]): [string, Rgb, Rgb][] => {
        const color = styled(mode, ruleColor(css, opener));
        return [card, page, tinted].map((surface) => [`${mode} ${opener}`, color, surface]);
      });
      const tag = styled(mode, ruleColor(planCss, ".line .tag {"));
      const fill = styled(mode, "--color-chart-primary");
      return [...text, ...[card, page].map((s): [string, Rgb, Rgb] => [`${mode} plan tag`, tag, mix(fill, s, 0.1)])];
    }));
  });

  it("keeps the selected run metric label at 4.5:1 on both series colors", () => {
    const [label] = capture(read("src/components/insights/RunAnalysisSection.tsx"),
      /active\s*\?\s*"text-\[color:var\((--[\w-]+)\)\]"/);
    expectRatios(modes.flatMap((mode) => ["--color-chart-primary", "--color-chart-secondary"]
      .map((fill): [string, Rgb, Rgb] => [`${mode} ${fill}`, styled(mode, label), styled(mode, fill)])));
  });

  it("keeps white labels on filled red buttons at 4.5:1, at rest and on hover", () => {
    const fillOf = (block: string) => capture(block, /background(?:-color)?:\s*var\((--[\w-]+)\)/)[0];
    const dialog = resolveColor(tokens, "dark", fillOf(darkRule(globalsCss, "button.bg-danger.text-white {")));
    const [hoverFill, hoverPercent] = capture(
      darkRule(globalsCss, "button.bg-danger.text-white.hover\\:bg-danger\\/90:hover {"),
      /color-mix\(in oklab, var\((--[\w-]+)\) (\d+)%/);
    const detailDark = detailCss.slice(detailCss.lastIndexOf("@media (prefers-color-scheme: dark)"));
    const detail = resolveColor(tokens, "dark", fillOf(darkRule(detailDark, ".btnDangerSolid,")));
    const [dim] = capture(blockAfter(detailCss, ".btnDangerSolid:hover:not(:disabled) {"), /brightness\(([\d.]+)\)/);
    const dimmed = (rgb: Rgb) => rgb.map((v) => Math.round(v * Number(dim))) as Rgb;
    const card = resolveColor(tokens, "dark", CARD);
    const lightDialog = resolveColor(tokens, "light", "--color-danger-raw");
    const lightDetail = resolveColor(tokens, "light", "--tw-red");
    expectRatios([
      ["dark dialog", WHITE, dialog],
      ["dark dialog hover", WHITE, mix(resolveColor(tokens, "dark", hoverFill), card, Number(hoverPercent) / 100)],
      ["dark workout detail", WHITE, detail],
      ["dark workout detail hover", dimmed(WHITE), dimmed(detail)],
      ["light dialog", WHITE, lightDialog],
      ["light workout detail", WHITE, lightDetail],
      ["light workout detail hover", dimmed(WHITE), dimmed(lightDetail)],
    ]);
  });

  it("keeps white text on filled amber buttons and hints at 4.5:1", () => {
    const checks: [string, Rgb, Rgb][] = ["runs", "workouts"].flatMap((page) =>
      capture(read(`src/app/(app)/${page}/page.tsx`), /bg-(amber-\d+) text-white [^"]*hover:bg-(amber-\d+)/)
        .map((shade): [string, Rgb, Rgb] => [`${page} ${shade}`, WHITE, palette(shade)]));
    const [hint] = capture(read("src/components/RouteDrawModal.tsx"), /z-\[999\] bg-(amber-\d+) text-white/);
    expectRatios([...checks, ["route drawing hint", WHITE, palette(hint)]]);
    expect(palette("amber-700")).toEqual([187, 77, 0]); // the converter matches the painted color
  });

  it("keeps the Finish Workout and copied-plan labels at 4.5:1, including hover", () => {
    const sources: [string, RegExp][] = [
      ["src/app/(app)/workout/[planId]/[weekIndex]/[weekday]/[[...sessionIndex]]/page.tsx", /"(min-h-11 px-6 [^"]*)"/],
      ["src/app/(app)/plans/page.tsx", /"(fixed bottom-6 [^"]*)"/],
    ];
    expectRatios(sources.flatMap(([file, anchor]) => {
      const [classes] = capture(read(file), anchor);
      const [fill] = capture(classes, /(?:^| )bg-\[color:var\((--[\w-]+)\)\]/);
      const [label] = capture(classes, /(?:^| )text-\[color:var\((--[\w-]+)\)\]/);
      const hover = /hover:bg-\[color:var\(--[\w-]+\)\]\/(\d+)/.exec(classes)?.[1];
      return modes.flatMap((mode): [string, Rgb, Rgb][] => {
        const rest = resolveColor(tokens, mode, fill);
        const text = resolveColor(tokens, mode, label);
        const under = resolveColor(tokens, mode, PAGE);
        return [[`${mode} ${file}`, text, rest],
          ...(hover ? [[`${mode} ${file} hover`, text, mix(rest, under, Number(hover) / 100)] as [string, Rgb, Rgb]] : [])];
      });
    }));
  });

  it("keeps health goal values and the goal check mark at 3:1 or better", () => {
    const health = read("src/app/(app)/health/page.tsx");
    const [prefix, suffix] = capture(health,
      /text-2xl font-bold mb-1"\s*style=\{\{ color: status !== "neutral" \? `var\((--[\w-]*)\$\{status\}([\w-]*)\)`/);
    const [tint] = capture(health, /color-mix\(in srgb, var\(--color-success\) (\d+)%, transparent\)/);
    const [badge] = capture(health, /rounded-full bg-primary text-\[color:var\((--[\w-]+)\)\]/);
    expectRatios(modes.flatMap((mode) => [
      ...tones.map((tone): [string, Rgb, Rgb, number] => [`${mode} ${tone} value`,
        resolveColor(tokens, mode, `${prefix}${tone}${suffix}`),
        resolveBackground(tokens, mode, `--color-${tone}-raw ${tint}% over ${PAGE}`), 3]),
      [`${mode} check mark`, resolveColor(tokens, mode, badge), resolveColor(tokens, mode, "--color-primary-raw"), 3] as [string, Rgb, Rgb, number],
    ]));
  });

  it("keeps faded red and blue text at 4.5:1 on hover", () => {
    const [red, redPercent] = capture(darkRule(globalsCss, ".hover\\:text-danger\\/80:hover {"),
      /color-mix\(in oklab, var\((--[\w-]+)\) (\d+)%/);
    const lightBlock = blockAfter(globalsCss, "@media (prefers-color-scheme: light)");
    const [blue, bluePercent] = capture(blockAfter(lightBlock, ".hover\\:text-primary\\/80:hover {"),
      /color-mix\(in oklab, var\((--[\w-]+)\) (\d+)%/);
    const fades = ["src/components/HealthGoalsModal.tsx", "src/components/layout/HubBanner.tsx"]
      .map((file) => Number(capture(read(file), /text-danger hover:opacity-(\d+)/)[0]) / 100);
    const faded = (mode: Mode, token: string, alpha: number, surface: string): [Rgb, Rgb] => {
      const base = resolveColor(tokens, mode, surface);
      return [mix(resolveColor(tokens, mode, token), base, alpha), base];
    };
    expectRatios([
      ["dark red link hover", ...faded("dark", red, Number(redPercent) / 100, CARD)],
      ...fades.map((alpha): [string, Rgb, Rgb] => [`dark red button hover ${alpha}`, ...faded("dark", "--color-danger-ink-raw", alpha, CARD)]),
      ["light blue link hover", ...faded("light", blue, Number(bluePercent) / 100, CARD)],
    ]);
  });

  const raceCard = () => capture(read("src/app/(app)/dashboard/page.tsx"), /function GoalRace([\s\S]*?)\nfunction /)[0];

  it("keeps the race card mountain art in a bottom strip that no text can reach", () => {
    const card = raceCard();
    const [link] = capture(card, /<Link [\s\S]*?className="([^"]*)"/);
    const [art] = capture(card, /<svg [\s\S]*?className="([^"]*)"/);
    const opacities = [...card.matchAll(/<path [^>]*opacity="([\d.]+)"/g)].map((m) => Number(m[1]));
    const [strip] = capture(art, /(?:^| )h-(\d+)(?= |$)/);
    expect(art.split(" ")).toEqual(expect.arrayContaining(["absolute", "inset-x-0", "bottom-0"]));
    // The reserved bottom padding equals the strip, and no later padding utility undoes it.
    expect(link.split(" ").filter((name) => /^(?:[a-z]+:)?(?:p|py|pb)-/.test(name))).toEqual([`pb-${strip}`]);
    // Order: lower mountain, snow cap, front slope, dashed trail.
    expect(opacities).toEqual([0.19, 0.4, 0.3, 0.7]);
  });

  it("keeps solid white race card text at 4.5:1 on the whole blue gradient, including hover", () => {
    const card = raceCard();
    const ends = capture(card, /from-\[(#\w+)\] to-\[(#\w+)\]/).map(parseHex);
    const brightness = Number(capture(card, /hover:brightness-(\d+)/)[0]) / 100;
    const [dateClass] = capture(card, /<time [^>]*className="([^"]*)"/);
    expect(dateClass.split(" ")).toContain("text-white");
    expect(card).not.toMatch(/text-white\/|opacity-\d/);
    expectRatios(ends.flatMap((end): [string, Rgb, Rgb][] => [
      ["race card text", WHITE, end],
      ["race card text on hover", WHITE, end.map((c) => Math.min(255, Math.round(c * brightness))) as Rgb],
    ]));
  });

  it("leaves icon colors as they were", () => {
    const moduleGuard = /> svg:not\(\[class\*="text-"\]\)\s*\{\s*color:\s*var\(--color-primary\)/;
    expect(personalCss).toMatch(moduleGuard);
    expect(healthCss).toMatch(moduleGuard);
    expect(healthCss).toContain(".panel .row > button[aria-pressed=true] { box-shadow: inset 0 -3px 0 var(--color-primary); }");
    for (const tone of tones) expect(globalsCss).toContain(`svg.text-${tone}`);
    expect(blockAfter(globalsCss, ".hover\\:text-danger\\/80:hover > svg {"))
      .toContain("var(--color-danger-raw) 80%");
    const lightBlock = blockAfter(globalsCss, "@media (prefers-color-scheme: light)");
    expect(blockAfter(lightBlock, ".hover\\:text-primary\\/80:hover > svg:not([class*=\"text-\"]) {"))
      .toContain("var(--color-primary-raw) 80%");
  });

  it("still rejects each old failing pair", () => {
    const old: [string, Rgb, Rgb, number?][] = [
      ["root blue on a dark card", styled("dark", "--color-primary"), resolveColor(tokens, "dark", CARD)],
      ["white on the light dark-mode series color", WHITE, styled("dark", "--color-chart-primary")],
      ["white on the dark-mode red fill", WHITE, styled("dark", "--color-danger")],
      ["white on amber-600", WHITE, palette("amber-600")],
      ["white on the light green fill", WHITE, styled("light", "--color-success")],
      ["raw amber value on its tint", styled("light", "--color-warning"),
        resolveBackground(tokens, "light", `--color-warning-raw 8% over ${PAGE}`), 3],
    ];
    expect(old.filter(([, fg, bg, minimum = 4.5]) => contrastRatio(fg, bg) >= minimum).map(([name]) => name)).toEqual([]);
  });
});

/* TW-03B-FIX-1: ring percentages (A-12) and purple workout headings (A-13). */

describe("ring percentages and workout headings (TW-03B-FIX-1)", () => {
  const tokens = readTokens();

  it("keeps every ring percentage at 4.5:1 on the card and its hover fill", () => {
    const [percent, inkToken] = capture(read("src/components/health/RingKpiCard.tsx"),
      /color-mix\(in srgb, \$\{color\} (\d+)%, var\((--[\w-]+)\)\)/);
    // All six metric mappings. Stand and Intensity use cyan in separate eras.
    const rings = capture(read("src/components/ActivityRings.tsx"), /RING_COLORS[^=]*= \{([\s\S]*?)\};/)[0];
    const names = [...rings.matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => `${name}-raw`);
    expect(names).toHaveLength(6);
    expect(new Set(names).size).toBe(5);
    expect(modes.flatMap((mode) => names.flatMap((name) => [CARD, PAGE].flatMap((surface) => {
      const text = mix(resolveColor(tokens, mode, name), resolveColor(tokens, mode, inkToken), Number(percent) / 100);
      const ratio = contrastRatio(text, resolveColor(tokens, mode, surface));
      return ratio >= 4.5 ? [] : [`${mode} ${name} on ${surface}: ${ratio.toFixed(2)}`];
    })))).toEqual([]);
  });

  it("keeps purple workout headings at 4.5:1 in both modes", () => {
    const detail = read("src/components/CrossTrainingPlanDetail.tsx");
    const headings = [
      capture(detail, /className="(text-xs font-bold uppercase tracking-wide [^"]*)"/)[0],
      capture(detail, /className="(text-xs font-bold [^"]* pt-1\.5 pb-0\.5 [^"]*)"/)[0],
      capture(detail, /onClick=\{addSection\}\s*className="([^"]*)"/)[0],
      capture(read("src/app/(app)/plans/page.tsx"), /<Dumbbell className="(w-5 h-5 [^"]*)"/)[0],
    ];
    for (const classes of headings) {
      expect(classes.split(" ")).toContain("text-chart-secondary");
      expect(classes).not.toMatch(/purple|violet|hover:text-/);
    }
    // An inline theme: the utility reads the raw token on the element itself.
    expect(declarations(blockAfter(globalsCss, "@theme inline")))
      .toContainEqual(["--color-chart-secondary", "var(--color-chart-secondary-raw)"]);
    expect(failures(tokens, modes.flatMap((mode) => [CARD, PAGE].map((surface): TextPairing => ({
      name: `workout heading on ${surface}`, mode, foreground: "--color-chart-secondary-raw",
      background: surface, minimum: 4.5,
    }))))).toEqual([]);
  });

  it("still rejects the old ring and heading colors", () => {
    const card = (mode: Mode) => resolveColor(tokens, mode, CARD);
    for (const name of ["success", "orange", "warning", "cyan", "recovery"]) {
      const token = name === "recovery" ? "--color-recovery-raw" : `--color-chart-${name}-raw`;
      expect(contrastRatio(resolveColor(tokens, "light", token), card("light"))).toBeLessThan(4.5);
    }
    expect(contrastRatio(palette("purple-600"), card("dark"))).toBeLessThan(4.5);
  });
});
