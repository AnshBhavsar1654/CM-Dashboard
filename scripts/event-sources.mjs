import { load } from 'cheerio';

const archive = 'https://cmogujarat.gov.in/en/news';
export const dayMs = 86_400_000;
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const datePattern = /\b(\d{1,2})[\s-]+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+(\d{4})\b/i;

export function parseDate(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value ?? '').trim();
  const named = text.match(datePattern);
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const parts = named || slash;
  const month = named ? months.findIndex(m => m.toLowerCase() === named[2].toLowerCase()) + 1 : Number(slash?.[2]);
  const iso = parts ? [parts[3], String(month).padStart(2, '0'), parts[1].padStart(2, '0')].join('-') : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(iso);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

export const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim();
export const key = text => clean(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function httpsUrl(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function sourceKey(value) {
  const url = httpsUrl(value);
  return url ? url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/$/, '') : '';
}

async function request(url, accept) {
  if (!httpsUrl(url)) throw new Error('Expected an HTTPS URL');
  return fetch(url, {
    headers: { 'User-Agent': 'CM-Dashboard/1.0', Accept: accept },
    signal: AbortSignal.timeout(10_000),
  });
}

async function page(url) {
  const response = await request(url, 'text/html');
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error(`HTTP ${response.status} for ${url}`), { status: response.status });
  }
  return { $: load(await response.text()), url: response.url };
}

export async function mapConcurrent(items, action) {
  const result = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, 5) }, async () => {
    while (next < items.length) {
      const index = next++;
      result[index] = await action(items[index]);
    }
  }));
  return result;
}

export async function fetchCmoEvents(since, today) {
  const candidates = new Map();
  let next = archive;
  const visited = new Set();
  while (next) {
    if (visited.has(next)) throw new Error('CMO archive pagination repeated a page');
    visited.add(next);
    const { $ } = await page(next);
    const listings = $('.news-listing .news_col');
    if (!listings.length) throw new Error(`No entries found on the CMO archive page ${next}`);

    let oldest = today;
    for (const item of listings) {
      const titleLink = $(item).find('.news-info h4 a');
      const url = httpsUrl(titleLink.attr('href'), archive);
      const date = parseDate($(item).find('.news-info .date').text());
      if (!date || url?.origin !== new URL(archive).origin || !url.pathname.startsWith('/en/latest-news/')) {
        throw new Error(`Unexpected listing on ${next}`);
      }
      url.pathname = url.pathname.replace(/\/{2,}/g, '/');
      if (date < oldest) oldest = date;
      if (date >= since && date <= today) candidates.set(sourceKey(url), { url: url.href, date });
    }
    const nextHref = $('.news-listing a[rel="next"]').attr('href');
    next = oldest < since || !nextHref ? null : new URL(nextHref, archive).href;
  }
  console.log(`Found ${candidates.size} releases across ${visited.size} CMO archive pages.`);
  return [...candidates.values()];
}

export async function readCmoEvent(listing) {
  const { $, url } = await page(listing.url);
  const title = clean($('h1.title').first().text());
  const body = $('.news_detail .field--name-body').first().find('p').map((_, p) => clean($(p).text())).get();
  if (!title || !body.length) throw new Error(`Cannot read CMO release ${listing.url}`);
  const detailDate = parseDate($('.news_detail .flex_social_icon + .date').first().text());
  return { title, body, date: detailDate ?? listing.date, url, photos: photoCandidates($, url, detailDate ?? listing.date) };
}

function photoCandidates($, url, date) {
  const images = [];
  const add = value => {
    const link = httpsUrl(value, url);
    if (!link) return;
    const path = link.pathname.toLowerCase();
    if (/logo|placeholder|no[-_]?image|default[-_]|favicon|youtube|gujarat-govt-cm|og-default|og-image|\.svg$/i.test(path)
      || /(^|\.)ytimg\.com$/.test(link.hostname)) return;
    const upload = path.match(/\/(20\d{2})[-/](\d{2})\//);
    if (date && upload && `${upload[1]}-${upload[2]}` < date.slice(0, 7)) {
      const monthStart = new Date(date.slice(0, 7) + '-01');
      const previousMonth = new Date(+monthStart - dayMs).toISOString().slice(0, 7);
      if (`${upload[1]}-${upload[2]}` !== previousMonth || Number(date.slice(8)) > 3) return;
    }
    if (!images.includes(link.href)) images.push(link.href);
  };
  $('.news_detail_banner img, article.post img.attachment-full, article.post img.wp-post-image, article.story > figure.ph > img, article .entry-content .wp-block-image img').each((_, img) => {
    add($(img).attr('data-src') || $(img).attr('src'));
  });
  $('meta[property="og:image"], meta[property="og:image:secure_url"], meta[name="twitter:image"], link[rel="image_src"]').each((_, tag) => {
    add($(tag).attr('content') || $(tag).attr('href'));
  });
  for (const tag of $('script[type="application/ld+json"]').toArray()) {
    let data;
    try {
      data = JSON.parse($(tag).text());
    } catch {
      continue;
    }
    for (const node of [data].flat().flatMap(item => item?.['@graph'] ?? [item])) {
      if (![node?.['@type']].flat().some(type => /Article$|BlogPosting$/.test(type))) continue;
      for (const image of [node.image].flat()) add(typeof image === 'string' ? image : image?.url || image?.contentUrl);
    }
  }
  return images;
}

export async function readSourcePhotos(source, date) {
  const { $, url } = await page(source);
  if (!$('h1').length || /^\/?$/.test(new URL(url).pathname)) return [];
  return photoCandidates($, url, date);
}

export function photoKey(link) {
  return sourceKey(link).replace(/-\d+x\d+(?=\.[^.]+$)/, '');
}

export async function verifyPhoto(link) {
  try {
    const response = await request(link, 'image/*');
    const reader = response.body?.getReader();
    try {
      const type = response.headers.get('content-type')?.split(';')[0];
      if (!response.ok || !reader || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type ?? '')) return null;
      if (Number(response.headers.get('content-length')) > 10 * 1024 * 1024) return null;
      const { value } = await reader.read();
      return value?.length > 12 && httpsUrl(response.url) ? response.url : null;
    } finally {
      if (reader) await reader.cancel();
    }
  } catch {
    return null;
  }
}
