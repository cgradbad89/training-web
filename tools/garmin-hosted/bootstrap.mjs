import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

const source = new URL("../../src/", import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    const url = specifier.startsWith("@/") ? new URL(specifier.slice(2), source) :
      specifier.startsWith(".") && context.parentURL?.startsWith("file:") ? new URL(specifier, context.parentURL) : undefined;
    if (url) {
      const typed = new URL(url.href + ".ts");
      if (existsSync(typed)) return next(typed.href, context);
    }
    return next(specifier, context);
  },
});
