// Edge Function "preview": по ссылке на товар возвращает название, картинку и цену.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: cors });

// Защита: функция ходит только на обычные публичные сайты
function checkUrl(value: string): URL {
  const u = new URL(value);
  const h = u.hostname.toLowerCase();
  const bad = !["http:", "https:"].includes(u.protocol) || u.port !== "" || u.username !== "" ||
    !h.includes(".") || h.includes(":") || /^[\d.]+$/.test(h) || /\.(local|internal|localhost)\.?$/.test(h);
  if (bad) throw new Error("bad url");
  return u;
}

async function getPage(start: URL) {
  let url = start;
  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; WishlistPreview/1.0)", "Accept": "text/html", "Accept-Language": "ru" },
    });
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next) { url = checkUrl(new URL(next, url).href); continue; }
    if (!res.ok || !res.body) throw new Error("status " + res.status);

    // читаем не больше 1,5 МБ
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < 1_500_000) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); size += value.length;
    }
    reader.cancel().catch(() => {});
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) { bytes.set(c, offset); offset += c.length; }
    const head = new TextDecoder().decode(bytes.slice(0, 3000));
    const cp1251 = /charset=["']?windows-1251/i.test((res.headers.get("content-type") ?? "") + head);
    return { html: new TextDecoder(cp1251 ? "windows-1251" : "utf-8").decode(bytes), url };
  }
  throw new Error("too many redirects");
}

const unescapeHtml = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
   .replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");

function meta(html: string, name: string): string {
  for (const tag of html.match(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi) ?? []) {
    const key = tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i)?.[1];
    if (key?.toLowerCase() !== name) continue;
    const m = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (m) return unescapeHtml(m[1] ?? m[2] ?? "").trim();
  }
  return "";
}

// Wildberries не отдаёт обычную страницу роботам, поэтому берём карточку с его сервера картинок.
// Это неофициальный способ: он может перестать работать.
async function wildberries(article: number) {
  const path = `/vol${Math.floor(article / 100000)}/part${Math.floor(article / 1000)}/${article}`;
  const hosts = Array.from({ length: 60 }, (_, i) => `https://basket-${String(i + 1).padStart(2, "0")}.wbbasket.ru`);
  return await Promise.any(hosts.map(async (host) => {
    const res = await fetch(host + path + "/info/ru/card.json", { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error("no");
    const card = await res.json();
    if (!card.imt_name) throw new Error("no");
    return { title: String(card.imt_name), image: host + path + "/images/big/1.webp", price: "" };
  }));
}

async function preview(link: string) {
  const start = checkUrl(link);
  const article = /(^|\.)wildberries\.ru$/.test(start.hostname) && start.pathname.match(/\/catalog\/(\d+)/)?.[1];
  if (article) return await wildberries(Number(article));

  const { html, url } = await getPage(start);
  const title = meta(html, "og:title") || unescapeHtml(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").trim();
  let image = meta(html, "og:image") || meta(html, "twitter:image");
  if (image) image = new URL(image, url).href;
  const amount = meta(html, "product:price:amount") || meta(html, "og:price:amount") || meta(html, "price");
  const currency = meta(html, "product:price:currency") || meta(html, "og:price:currency") || meta(html, "pricecurrency");
  const price = amount ? `${amount} ${!currency || currency === "RUB" ? "₽" : currency}` : "";
  // страницы-заглушки «подтвердите, что вы не робот» не считаем товаром
  if (!image && /captcha|antibot|доступ ограничен|access denied|почти готово|just a moment/i.test(title)) throw new Error("blocked");
  return { title: title.slice(0, 200), image, price: price.slice(0, 50) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  // только для вошедших пользователей
  const token = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
  const db = createClient(Deno.env.get("SUPABASE_URL")!, req.headers.get("apikey") ?? "");
  const { data } = await db.auth.getUser(token);
  if (!data.user) return reply({ error: "auth" }, 401);

  try {
    const { url } = await req.json();
    return reply(await preview(String(url)));
  } catch {
    return reply({ title: "", image: "", price: "" });
  }
});
