import { createServerFn } from "@tanstack/react-start";
import { parseFipiPage, type FipiBook } from "./fipi.ts";

const PAGE = "https://www.investify.pk/fipi-lipi";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

let cache: { at: number; book: FipiBook } | null = null;

export const getFipiLipi = createServerFn({ method: "GET" }).handler(async () => {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.book;
  const res = await fetch(PAGE, {
    headers: { "User-Agent": UA, Accept: "text/html" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error("FIPI data did not load.");
  const book = parseFipiPage(await res.text());
  cache = { at: Date.now(), book };
  return book;
});
