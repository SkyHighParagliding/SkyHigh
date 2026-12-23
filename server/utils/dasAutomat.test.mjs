/**
 * Das T-Shirt Automat store reader tests (pure, no I/O).
 * Run with:  node --import tsx/esm server/utils/dasAutomat.test.mjs
 */
import { parseDasProducts, storeBase } from "./dasAutomat.ts";

let passed = 0, failed = 0;
function assert(c, m) { if (c) { console.log(`  ok ${m}`); passed++; } else { console.log(`  FAIL ${m}`); failed++; } }

// Trimmed from skyhigh.dasautomat.com/shop on 2026-12-23 (first item has an extra class).
const item = (cls, id, slug, name, price) => `<li class="${cls}"> <div class="dn-grid-image" data-first-item-thumb-url="/ssc/i/x/${id}/300/300/product.jpg?1">
 <img class="dn-product-thumbnail-image" alt="${name} Thumbnail" src="/rshared/ssc/i/placeholder/300/300/placeholder.png" data-src="/ssc/i/decorated_product_listing_image_quality/${id}/600/600/FFFFFF/1/0/product.jpg?17" />
 <a href="/shop/view_product/${id}/${slug}" aria-label="${name}"></a></div>
 <h4><a href="/shop/view_product/${id}/${slug}"><span class='dn-name'>${name}</span></a></h4>
 <span><script type="text/javascript"> <!-- pwCurArea(${price}, null, null, true, null, null, null, true, "w-3_1", 0, "", [49.09,10.91], 0.0, 66.0, 1.1, false); --> </script></span></li>`;
const html = `<ul class="dn-grid">${item("dn-grid-item dn-first", "29693751", "Hoodie-Dark-Print", "Hoodie Dark Print", "66.0")}${item("dn-grid-item", "29669826", "Portland-2027-Light-Print-Front-Back", "Portland 2027 Light Print Front &amp; Back", "55.0")}${item("dn-grid-item", "29669826", "dup", "Duplicate", "1")}</ul>`;

console.log("Reading the store page");
const p = parseDasProducts(html, "https://skyhigh.dasautomat.com");
assert(p.length === 2, "two products, duplicate dropped");
assert(p[0].id === "das-29693751" && p[0].name === "Hoodie Dark Print" && p[0].price === "66.00", "first item: id, name, price");
assert(p[1].name === "Portland 2027 Light Print Front & Back" && p[1].price === "55.00", "HTML entities decoded");
assert(p[0].images[0] === "https://skyhigh.dasautomat.com/ssc/i/decorated_product_listing_image_quality/29693751/600/600/FFFFFF/1/0/product.jpg?17", "600 px picture, absolute, not the placeholder");
assert(p[0].shopUrl === "https://skyhigh.dasautomat.com/shop/view_product/29693751/Hoodie-Dark-Print", "Buy link goes to the store's product page");
assert(p[0].currency === "AUD" && p[0].imageFit === "contain", "AUD, square pictures not cropped");
assert(parseDasProducts("<html>no shop</html>", "https://skyhigh.dasautomat.com").length === 0, "page without products gives none");

console.log("Store address");
assert(storeBase(undefined) === "https://skyhigh.dasautomat.com", "default store");
assert(storeBase("https://skyhigh.dasautomat.com/shop") === "https://skyhigh.dasautomat.com", "path dropped");
assert(storeBase("http://skyhigh.dasautomat.com") === null, "http refused");
assert(storeBase("https://example.com") === null && storeBase("https://xdasautomat.com") === null, "other sites refused");
assert(storeBase("not a url") === null, "rubbish refused");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
