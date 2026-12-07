import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  dayMs, clean, key, parseDate, sourceKey, photoKey, fetchCmoEvents, mapConcurrent,
  readCmoEvent, readSourcePhotos, verifyPhoto,
} from './event-sources.mjs';

const workbookPath = fileURLToPath(new URL('../data/cm_visits.xlsx', import.meta.url));
const headers = [
  'Month-Year', 'Date', 'Day', 'Event Title', 'Event Type', 'District', 'Venue', 'Latitude',
  'Longitude', 'Region', 'Is Tribal', 'Sector', 'Event Mode', 'Geo Tag', 'Image Link',
  'Source Link', 'Event Category', 'Event Code', 'Month', 'Error Field', 'Reach (in thousands)',
];
const calendar = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', month: 'long', weekday: 'long',
});
const regionDistricts = {
  'North Gujarat': ['Ahmedabad', 'Gandhinagar', 'Mahesana', 'Banaskantha', 'Sabarkantha', 'Patan', 'Aravalli', 'Vav-Tharad'],
  'Central Gujarat': ['Vadodara', 'Anand', 'Kheda', 'Dahod', 'Panchmahal', 'Mahisagar', 'Chhota Udepur'],
  'South Gujarat': ['Surat', 'Bharuch', 'Narmada', 'Navsari', 'Tapi', 'Valsad', 'Dang'],
  Saurashtra: ['Rajkot', 'Jamnagar', 'Devbhoomi Dwarka', 'Porbandar', 'Junagadh', 'Gir Somnath', 'Amreli', 'Bhavnagar', 'Botad', 'Surendranagar', 'Morbi'],
  Kutch: ['Kutch'],
  'Out of Gujarat': ['Out of State'],
};
const tribal = new Set(['Dahod', 'Narmada', 'Navsari', 'Tapi', 'Valsad', 'Dang', 'Chhota Udepur', 'Mahisagar']);
const places = {
  Gandhidham: 'Kutch', Kandla: 'Kutch', Bhuj: 'Kutch', Anjar: 'Kutch', Kachchh: 'Kutch',
  Garbada: 'Dahod', Patadungari: 'Dahod', Ratanmahal: 'Dahod', Pipargota: 'Dahod',
  Chandawada: 'Dahod', Sarabali: 'Dahod', Vadnagar: 'Mahesana', Mehsana: 'Mahesana',
  Unjha: 'Mahesana', Adalaj: 'Gandhinagar', 'GIFT City': 'Gandhinagar', Rupal: 'Gandhinagar',
  Vadtal: 'Kheda', Nadiad: 'Kheda', 'Ekta Nagar': 'Narmada', Ektanagar: 'Narmada', Kevadia: 'Narmada',
  'Statue of Unity': 'Narmada', Dwarka: 'Devbhoomi Dwarka', Shivrajpur: 'Devbhoomi Dwarka',
  Ambaji: 'Banaskantha', Shankheshwar: 'Patan', Nandawala: 'Valsad',
  'New Delhi': 'Out of State', Delhi: 'Out of State', Mumbai: 'Out of State',
  Memnagar: 'Ahmedabad', Sabarmati: 'Ahmedabad', Ghatlodia: 'Ahmedabad', Dholera: 'Ahmedabad',
  Lothal: 'Ahmedabad', Gota: 'Ahmedabad', Sola: 'Ahmedabad', Bhadaj: 'Ahmedabad',
  Bopal: 'Ahmedabad', Naranpura: 'Ahmedabad', 'Kirti Mandir': 'Porbandar',
  'Mahatma Mandir': 'Gandhinagar',
};
const regions = new Map(Object.entries(regionDistricts).flatMap(([region, districts]) =>
  districts.map(district => [district, region])));
for (const district of regions.keys()) if (district !== 'Out of State') places[district] = district;
const placePattern = Object.keys(places).sort((a, b) => b.length - a.length).join('|');
const placeNames = new Map(Object.keys(places).map(place => [key(place), place]));

function location(event) {
  const dateline = /^[\p{L} ]{2,30}(?:,\s*\d{1,2}\s+[a-z]+\s+\d{4})?\s*:\s*/iu;
  const report = event.body.find(paragraph => dateline.test(paragraph));
  const body = event.body.map(paragraph => paragraph.replace(dateline, ''));
  const contextual = new RegExp(`\\b(?:at|in|from)\\s+(?:the\\s+)?(${placePattern})\\b`, 'i');
  const plain = new RegExp(`\\b(${placePattern})\\b`, 'i');
  const lead = body.slice(0, 5).join(' ');
  const inReport = report?.replace(dateline, '').match(contextual)?.[1];
  const titlePlace = event.title.match(contextual)?.[1];
  const inLead = lead.match(contextual)?.[1];
  const titleVenue = placeNames.get(key(titlePlace));
  const leadVenue = placeNames.get(key(inLead));
  const eventPlace = titleVenue && places[leadVenue] === titleVenue && leadVenue !== titleVenue
    ? leadVenue : titlePlace;
  const adminVenue = /\b(?:SWAGAT|held at the Chief Minister.s office)\b/i.test(report ?? '') ? 'Gandhinagar' : undefined;
  const start = lead.match(new RegExp(`\\bflagged off from\\s+(?:the\\s+)?(${placePattern})\\b`, 'i'))?.[1];
  const venue = placeNames.get(key(adminVenue || start || eventPlace || inReport || inLead || event.title.match(plain)?.[1]));
  return { venue, district: places[venue] };
}

const categories = [
  [/inaugurat|dedicat|foundation stone|groundbreak/i, 'Government Event', 'Government Inauguration'],
  [/flag[s ]*off|launch|appointment letters|distribut/i, 'Government Event', 'Government Launch Event'],
  [/temple|shrine|gurudwara|prayer|darshan|blessings|satsang/i, 'Cultural & Religious Event', 'Temple Visit'],
  [/investor|investment summit|business summit/i, 'Government Event', 'Investor meet'],
  [/review|inspect|assess/i, 'Government Event', 'Inspection Visit'],
  [/public grievance|interact|listen|shares? (a )?meal|visit.*(home|family|residence)/i, 'Social Event', 'Community Interaction'],
  [/pays? (floral )?tribute|anniversary|celebrat|commemorat|festival/i, 'Cultural & Religious Event', 'Government Cultural Event'],
  [/rally|roadshow|bjp|party workers/i, 'Political Event', 'Public Rally'],
  [/chintan shivir/i, 'Government Event', 'Chintan Shibir'],
  [/meet[s ]|calls? on|courtesy/i, 'Government Event', 'Courtsey Visit'],
];
const sectors = [
  [/health|hospital|medical|orthopaedic/i, 'Health'],
  [/education|school|student|library|university|teachers?/i, 'Education'],
  [/tribal|janjatiya|adivasi/i, 'Tribal Development'],
  [/touris|beach/i, 'Tourism'],
  [/road|highway|bridge/i, 'Roads & Buildings'],
  [/railway|transport|electric bus|port\b/i, 'Ports & Transport'],
  [/water|irrigat|lake|reservoir/i, 'Water'],
  [/forest|plantation|wildlife/i, 'Forest'],
  [/farmer|agricultur|dairy/i, 'Agriculture'],
  [/urban|municipal|civic amenit/i, 'Urban'],
  [/industrial|industry|industries|investment|investor/i, 'Industries & Mines'],
  [/sports|games|tournament|culture|heritage/i, 'Sports, Youth & Culture'],
  [/police|security/i, 'Home'],
  [/technology|semiconductor|digital/i, 'Science & Technology'],
  [/governance|civil service|appointment letters|public grievance/i, 'General Administration'],
];

function eventValues(event, byVenue, byDistrict) {
  const { venue, district } = location(event);
  const known = byDistrict.get(district);
  const point = byVenue.get(`${district}:${key(venue)}`) ?? (district !== 'Kutch' ? byVenue.get(`${district}:${key(district)}`) : null);
  const [, type, category] = categories.find(([pattern]) => pattern.test(event.title))
    ?? [null, 'Government Event', 'Institutional Event'];
  const sector = sectors.find(([pattern]) => pattern.test(event.title))?.[1];
  const date = new Date(event.date);
  const parts = Object.fromEntries(calendar.formatToParts(date).map(({ type, value }) => [type, value]));
  const monthDate = new Date(event.date.slice(0, 7) + '-01');
  return [
    monthDate, `${date.getUTCDate()}-${parts.month.slice(0, 3)}-${date.getUTCFullYear()}`, parts.weekday,
    event.title, type, district ?? null, venue ?? null, point?.[0] ?? null, point?.[1] ?? null,
    known?.region ?? regions.get(district) ?? null, known?.tribal ?? (district ? (tribal.has(district) ? 'Yes' : 'No') : null),
    sector ?? (type === 'Cultural & Religious Event' || type === 'Political Event' ? 'Not Applicable' : null),
    district ? (district === 'Gandhinagar' ? 'At Home Event' : 'Out of Home Event') : null,
    point?.join(',') ?? null, event.image ?? null, event.url, category,
    (date.getUTCFullYear() % 100) * 100 + date.getUTCMonth() + 1, parts.month, null, null,
  ];
}

const titleWords = title => new Set(key(title.replace(/\bmeeting\b/gi, 'meet')).split(' ').filter(word =>
  word.length > 2 && !/^(shri|bhupendra|patel|gujarat|chief|minister|the|for|and|with|from)$/.test(word)));
function sameTitle(left, right) {
  if (key(left) === key(right)) return true;
  const first = titleWords(left);
  const second = titleWords(right);
  const common = [...first].filter(word => second.has(word)).length;
  return common >= 4 && common / Math.max(first.size, second.size) >= 0.75;
}

function sameHistoricalEvent(event, existing) {
  if (!existing.row || sourceKey(existing.url).startsWith('cmogujarat.gov.in/')) return false;
  if (existing.row.getCell(6).text !== location(event).district) return false;
  const words = titleWords(existing.title);
  const articleWords = titleWords([event.title, ...event.body.slice(0, 3)].join(' '));
  const common = [...words].filter(word => articleWords.has(word)).length;
  return common >= 4 && common / words.size >= 0.75;
}

async function updateWorkbook(workbook, original) {
  const lockPath = workbookPath + '.lock';
  const tempPath = workbookPath + '.' + randomUUID() + '.tmp';
  const lock = await open(lockPath, 'wx');
  try {
    await workbook.xlsx.writeFile(tempPath);
    if (!(await readFile(workbookPath)).equals(original)) {
      throw new Error('Workbook changed during the update. Run the command again.');
    }
    await rename(tempPath, workbookPath);
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
    await rm(tempPath, { force: true });
  }
}

async function main() {
  const { values: options } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, 'images-only': { type: 'boolean' },
    since: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (options.help) {
    console.log('npm run update:data -- [--dry-run] [--images-only | --since YYYY-MM-DD]');
    return;
  }
  const sinceOption = options.since && parseDate(options.since);
  if (options.since !== undefined && (sinceOption !== options.since || options['images-only'])) {
    throw new Error('--since requires YYYY-MM-DD and is used only when fetching new events.');
  }

  const workbook = new ExcelJS.Workbook();
  const original = await readFile(workbookPath);
  await workbook.xlsx.load(original);
  const sheet = workbook.getWorksheet('Data');
  if (!sheet || !headers.every((header, index) => sheet.getRow(1).getCell(index + 1).text === header)) {
    throw new Error('The Data worksheet does not match the expected 21-column format.');
  }
  const rows = [];
  const byVenue = new Map();
  const byDistrict = new Map();
  sheet.eachRow(row => {
    if (row.number === 1) return;
    const title = row.getCell(4).text;
    const date = parseDate(row.getCell(2).value);
    if (!title || !date) return;
    rows.push({ row, title, date, url: row.getCell(16).text, image: row.getCell(15).text });
    const district = row.getCell(6).text;
    const venue = row.getCell(7).text;
    const lat = row.getCell(8).value;
    const lng = row.getCell(9).value;
    const venueKey = `${district}:${key(venue)}`;
    if (district && venue && typeof lat === 'number' && typeof lng === 'number' && lat && lng) {
      if (!byVenue.has(venueKey)) byVenue.set(venueKey, [lat, lng]);
      else if (byVenue.get(venueKey)?.join(',') !== [lat, lng].join(',')) byVenue.set(venueKey, null);
    }
    if (district) byDistrict.set(district, { region: row.getCell(10).text, tribal: row.getCell(11).text });
  });
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short' }).format(new Date());
  const latest = rows.map(row => row.date).sort().at(-1);
  const since = sinceOption || (latest && new Date(+new Date(latest) - dayMs).toISOString().slice(0, 10));
  const knownSources = new Set(rows.map(row => sourceKey(row.url)));
  const pending = [];
  if (!options['images-only']) {
    if (!since || since > today) throw new Error('Pass --since with a date on or before today.');
    const listings = await fetchCmoEvents(since, today);
    const candidates = await mapConcurrent(listings.filter(event => !knownSources.has(sourceKey(event.url))), async listing => {
      try {
        return await readCmoEvent(listing);
      } catch (error) {
        if (error.status !== 404 && error.status !== 410) throw error;
        console.warn(`Skipping unavailable CMO release: ${error.message}`);
        return null;
      }
    });
    const alternatePhotos = new Map();
    for (const candidate of candidates.filter(Boolean).sort((a, b) => a.date.localeCompare(b.date))) {
      const { title, body, date, url } = candidate;
      if (date < since || date > today || knownSources.has(sourceKey(url))) continue;
      if (/\b(?:will|to)\s+(?:inaugurate|visit|launch|attend|participate|hold|undertake)\b/i.test(title)) continue;
      if (/\b(?:takes? (?:a |an )?(?:important |sensitive )?decision|congratulates?)\b/i.test(title)) continue;
      if (!/\b(?:Bhupendra(?:bhai)? Patel|Chief Minister|Gujarat CM)\b/i.test([title, ...body.slice(0, 4)].join(' '))) continue;
      const duplicate = [...rows, ...pending].find(event => event.date === date &&
        (sameTitle(title, event.title) || sameHistoricalEvent(candidate, event)));
      if (duplicate) {
        if (duplicate.row && !duplicate.image) alternatePhotos.set(duplicate.row.number, candidate.photos);
        continue;
      }
      pending.push(candidate);
      knownSources.add(sourceKey(url));
    }
    for (const event of rows) event.alternatePhotos = alternatePhotos.get(event.row.number);
  }

  const missing = rows.filter(row => !row.image && sourceKey(row.url));
  console.log(`Checking source photos for ${missing.length} existing and ${pending.length} new events.`);
  const sourcePhotos = await mapConcurrent(missing, async event => {
    try {
      return [...new Set([...await readSourcePhotos(event.url, event.date), ...(event.alternatePhotos ?? [])])];
    } catch (error) {
      console.warn(`Row ${event.row.number}: ${error.message}`);
      return event.alternatePhotos ?? [];
    }
  });
  const photoEvents = [...missing.map((event, index) => ({ ...event, photos: sourcePhotos[index] })), ...pending];
  const seenPhotos = new Map(rows.filter(row => row.image).map(row => [photoKey(row.image), sourceKey(row.url)]));
  const repeatedPhotos = new Set();
  for (const event of photoEvents) {
    for (const photo of event.photos) {
      const id = photoKey(photo);
      const owner = sourceKey(event.url);
      if (seenPhotos.has(id) && seenPhotos.get(id) !== owner) repeatedPhotos.add(id);
      else seenPhotos.set(id, owner);
    }
  }
  await mapConcurrent(photoEvents, async event => {
    for (const photo of event.photos) {
      if (repeatedPhotos.has(photoKey(photo))) continue;
      event.image = await verifyPhoto(photo);
      if (event.image) break;
    }
  });
  let backfilled = 0;
  for (const event of photoEvents) {
    if (!event.row || !event.image) continue;
    event.row.getCell(15).value = event.image;
    backfilled++;
  }

  const template = rows.at(-1)?.row;
  for (const event of pending) {
    const row = sheet.addRow(eventValues(event, byVenue, byDistrict));
    if (template) headers.forEach((_, index) => {
      row.getCell(index + 1).style = template.getCell(index + 1).style;
    });
    row.getCell(1).numFmt = 'mmmm yyyy';
    console.log(`${event.date} | ${row.getCell(6).text || 'District unknown'} | ${event.title}`);
  }
  if (pending.length && sheet.autoFilter) sheet.autoFilter = `A1:U${sheet.lastRow.number}`;
  if (backfilled || pending.length) {
    const allDates = [...rows, ...pending].map(event => event.date).sort();
    const notes = workbook.getWorksheet('Notes');
    if (notes?.getCell('A1').text === 'About this sheet') {
      notes.getCell('A2').value = `${allDates.length} publicly reported events involving Gujarat CM Bhupendra Patel, ${allDates[0]} to ${allDates.at(-1)}.`;
      notes.getCell('A7').value = 'Image Link contains a reachable publisher photo when available. Alternate photo sources may be recorded in cell notes. Reach and Error Field are left blank.';
      notes.getCell('A8').value = 'Automated updates use the Gujarat CMO news archive. New coordinates reuse a matching workbook venue or approximate district point when available.';
    }
    if (!options['dry-run']) await updateWorkbook(workbook, original);
  }
  console.log(`${options['dry-run'] ? 'Dry run: would append' : 'Appended'} ${pending.length} events (${pending.filter(event => event.image).length} with photos) and ${options['dry-run'] ? 'would backfill' : 'backfilled'} ${backfilled} existing photos. ${rows.filter(row => !row.row.getCell(15).text).length} existing entries still lack a photo.`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
