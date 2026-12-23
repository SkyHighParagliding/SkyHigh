/**
 * Reads the club merch store on Das T-Shirt Automat (skyhigh.dasautomat.com) for the Shop page.
 * The store has no product feed: its /shop page is server-rendered HTML, one
 * <li class="dn-grid-item"> per product with its name, picture and price (in a
 * pwCurArea(price, …) call, AUD incl. GST). Pure: no fetching, no database.
 */
import type { MappedProduct } from "../routes/shop.js";

export const DEFAULT_STORE_URL = "https://skyhigh.dasautomat.com";
/** The store address from settings, only if it is an https Das Automat address (the server fetches it). */
export function storeBase(url: string | undefined): string | null {
  try {
    const u = new URL(url || DEFAULT_STORE_URL);
    return u.protocol === "https:" && (u.hostname === "dasautomat.com" || u.hostname.endsWith(".dasautomat.com")) ? u.origin : null;
  } catch { return null; }
}

const unescapeHtml = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

export function parseDasProducts(html: string, base: string): MappedProduct[] {
  const out: MappedProduct[] = [];
  for (const item of html.split(/<li class="dn-grid-item[^"]*">/).slice(1)) {
    const link = item.match(/href="(\/shop\/view_product\/(\d+)\/[^"]*)"/);
    const name = item.match(/class=['"]dn-name['"]>([^<]*)</);
    if (!link || !name) continue;
    const price = item.match(/pwCurArea\(\s*([\d.]+)/);
    const img = item.match(/data-src="([^"]+)"/) ?? item.match(/data-first-item-thumb-url="([^"]+)"/);
    const id = `das-${link[2]}`;
    if (out.some(p => p.id === id)) continue;
    out.push({
      id, name: unescapeHtml(name[1].trim()), description: "",
      price: price ? Number(price[1]).toFixed(2) : "", currency: "AUD",
      images: img ? [new URL(unescapeHtml(img[1]), base).href] : [],
      stockStatus: "available", quantity: null, slug: link[2],
      shopUrl: new URL(link[1], base).href, category: "", imageFit: "contain",
    });
  }
  return out;
}

