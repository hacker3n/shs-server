/**
 * SHS Modern Server — PostgreSQL (Neon.tech) Engine
 * Arhitectură Server-Driven, Securizată & Anti-Hack
 */

const express = require('express');
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

// Configurare Bază de Date Neon.tech
const NEON_DEFAULT_URL = 'postgresql://neondb_owner:npg_e2sG9CHcNzMA@ep-aged-dust-banl2zss-pooler.c-8.eu-central-1.aws.neon.tech/neondb?sslmode=require';
const DATABASE_URL = process.env.DATABASE_URL || NEON_DEFAULT_URL;

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

pool.on('error', (err) => {
  console.error('[PG POOL IDLE ERROR]', err.message);
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// CORS & No-Cache Headers
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.header('Pragma', 'no-cache');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// ============================================================================
// BAZA DE DATE - FUNCȚII HELPER (NEON POSTGRESQL)
// ============================================================================

async function dbQuery(text, params) {
  try {
    return await pool.query(text, params);
  } catch (err) {
    console.error('[DB ERROR]', text, err.message);
    throw err;
  }
}

async function initDb() {
  try {
    await dbQuery(`
      CREATE TABLE IF NOT EXISTS devices (
        device_id VARCHAR(100) PRIMARY KEY,
        model VARCHAR(100),
        app_version VARCHAR(50),
        ip VARCHAR(50),
        status VARCHAR(20) DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        last_seen TIMESTAMP DEFAULT NOW(),
        lat DOUBLE PRECISION,
        lng DOUBLE PRECISION,
        speed DOUBLE PRECISION,
        location_updated_at TIMESTAMP,
        radar_active BOOLEAN DEFAULT false,
        cancel_active BOOLEAN DEFAULT false
      );
      CREATE TABLE IF NOT EXISTS subscriptions (
        device_id VARCHAR(100) PRIMARY KEY,
        valid_until TIMESTAMP,
        radar_valid_until TIMESTAMP,
        cancel_valid_until TIMESTAMP,
        is_trial BOOLEAN DEFAULT FALSE,
        plan_name VARCHAR(100),
        updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS clients (
        phone VARCHAR(40) PRIMARY KEY,
        tags JSONB DEFAULT '{}'::jsonb,
        user_tags JSONB DEFAULT '{}'::jsonb,
        reviews JSONB DEFAULT '[]'::jsonb,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS custom_events (
        id SERIAL PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        place VARCHAR(255) DEFAULT 'Chișinău',
        lat DOUBLE PRECISION,
        lon DOUBLE PRECISION,
        starts_ms BIGINT NOT NULL,
        ends_ms BIGINT NOT NULL,
        people INTEGER,
        note VARCHAR(255) DEFAULT '',
        status VARCHAR(30) DEFAULT 'active',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS kv (
        name TEXT PRIMARY KEY,
        data JSONB DEFAULT '{}'::jsonb,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS user_tags JSONB DEFAULT '{}'::jsonb;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS reviews JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS radar_valid_until TIMESTAMP;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancel_valid_until TIMESTAMP;
      ALTER TABLE devices ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
      ALTER TABLE devices ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION;
      ALTER TABLE devices ADD COLUMN IF NOT EXISTS speed DOUBLE PRECISION;
      ALTER TABLE devices ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMP;
      ALTER TABLE devices ADD COLUMN IF NOT EXISTS radar_active BOOLEAN DEFAULT false;
      ALTER TABLE devices ADD COLUMN IF NOT EXISTS cancel_active BOOLEAN DEFAULT false;
      UPDATE devices SET model = 'Lenovo Legion Y700 gen4' WHERE device_id = 'acd8baad0dd2b78e';
      UPDATE devices SET model = 'Google Pixel' WHERE device_id = 'a4ed3e0f12bbea0c';
    `);
    await migrateKvClientsToSql();
    console.log('[DB] Schemă inițializată cu succes');
  } catch (err) {
    console.error('[DB INIT ERROR]', err.message);
  }
}

// ----------------------------------------------------------------------------
// Bază Universală Google Play Certificată (Peste 48,000 Modele Android Oficiale)
// ----------------------------------------------------------------------------
let devModelMap = null;
function getDeviceDbMap() {
  if (devModelMap) return devModelMap;
  devModelMap = new Map();
  try {
    const devList = require('android-device-list');
    const all = devList.deviceList();
    for (const d of all) {
      const brand = (d.brand || '').trim();
      const name = (d.name || '').trim();
      let full = name;
      if (brand && !full.toLowerCase().startsWith(brand.toLowerCase())) {
        full = `${brand} ${full}`;
      }
      if (d.model) {
        const k = d.model.trim().toLowerCase();
        if (!devModelMap.has(k)) devModelMap.set(k, full);
      }
      if (d.device) {
        const k = d.device.trim().toLowerCase();
        if (!devModelMap.has(k)) devModelMap.set(k, full);
      }
    }
  } catch (err) {
    console.error('[DEVICE DB ERROR]', err.message);
  }
  return devModelMap;
}

// Rezolvator Nume Comercial Model Dispozitiv Universal
function resolveDeviceModel(raw) {
  if (!raw || typeof raw !== 'string') return 'Dispozitiv Android';
  const m = raw.trim();
  const mUpper = m.toUpperCase();
  const mLower = m.toLowerCase();

  // 1. Prioritate absolută: Tableta utilizatorului TB322FC / TB322 / TB320 / Y700 -> Lenovo Legion Y700 gen4
  if (mUpper.includes('TB322') || mUpper.includes('TB320') || mUpper.includes('Y700') || mUpper.includes('TB-Q706') || mUpper.includes('LEGION Y700')) {
    return 'Lenovo Legion Y700 gen4';
  }

  // 2. Google / Emulatoare
  if (mUpper.includes('G82U8') || mUpper.includes('SDK_GPHONE') || mUpper.includes('GOLDFISH') || mUpper.includes('GENERIC_X86')) {
    if (mUpper.includes('G82U8')) return 'Google Pixel';
    return 'Google Pixel (Emulator)';
  }
  if (mUpper.startsWith('PIXEL')) return 'Google ' + m;

  // 3. Dacă este deja un nume curat comercial (nu re-converti dacă a fost deja rezolvat!)
  if (/(galaxy|redmi|poco|pixel|legion|tab|xperia|motorola|huawei|xiaomi|samsung|lenovo|oppo|vivo|oneplus|honor|realme)/i.test(m) && !mUpper.startsWith('SM-') && !/^[0-9]{4,}/.test(m)) {
    return m;
  }

  // 4. Căutare exactă în baza oficială de 48,000+ modele Google Play
  const db = getDeviceDbMap();
  if (db && db.has(mLower)) {
    return db.get(mLower);
  }

  // 5. Căutare după prefix cod (ex: "SM-G950F/DS" -> "sm-g950f")
  const baseCode = mLower.split(/[/_\s-]/)[0];
  if (baseCode && db && db.has(baseCode)) {
    return db.get(baseCode);
  }

  // 6. Lenovo Alte Tablete
  if (mUpper.includes('TB128')) return 'Lenovo Tab M10 Plus (3rd Gen)';
  if (mUpper.includes('TB125')) return 'Lenovo Tab M10 (3rd Gen)';
  if (mUpper.includes('TB-X606') || mUpper.includes('TBX606')) return 'Lenovo Tab M10 FHD Plus';
  if (mUpper.includes('TB-X505') || mUpper.includes('TBX505')) return 'Lenovo Tab M10';
  if (mUpper.includes('TB-J606') || mUpper.includes('TBJ606')) return 'Lenovo Tab P11';
  if (mUpper.includes('TB-J706') || mUpper.includes('TBJ706')) return 'Lenovo Tab P11 Pro';
  if (mUpper.includes('TB-J616') || mUpper.includes('TBJ616')) return 'Lenovo Tab P11 Plus';
  if (mUpper.includes('TB-J716') || mUpper.includes('TBJ716')) return 'Lenovo Tab P12 Pro';
  if (mUpper.includes('TB370') || mUpper.includes('TB371')) return 'Lenovo Tab P12';

  // 7. Samsung Seria S (Inclusiv S24, S23, S22, S21 etc.)
  if (mUpper.includes('SM-S928')) return 'Samsung Galaxy S24 Ultra';
  if (mUpper.includes('SM-S926')) return 'Samsung Galaxy S24+';
  if (mUpper.includes('SM-S921')) return 'Samsung Galaxy S24';
  if (mUpper.includes('SM-S711')) return 'Samsung Galaxy S23 FE';
  if (mUpper.includes('SM-S918')) return 'Samsung Galaxy S23 Ultra';
  if (mUpper.includes('SM-S916')) return 'Samsung Galaxy S23+';
  if (mUpper.includes('SM-S911')) return 'Samsung Galaxy S23';
  if (mUpper.includes('SM-S908')) return 'Samsung Galaxy S22 Ultra';
  if (mUpper.includes('SM-S906')) return 'Samsung Galaxy S22+';
  if (mUpper.includes('SM-S901')) return 'Samsung Galaxy S22';
  if (mUpper.includes('SM-G998')) return 'Samsung Galaxy S21 Ultra';
  if (mUpper.includes('SM-G996')) return 'Samsung Galaxy S21+';
  if (mUpper.includes('SM-G991')) return 'Samsung Galaxy S21';
  if (mUpper.includes('SM-G990')) return 'Samsung Galaxy S21 FE';
  if (mUpper.includes('SM-G988')) return 'Samsung Galaxy S20 Ultra';
  if (mUpper.includes('SM-G985') || mUpper.includes('SM-G986')) return 'Samsung Galaxy S20+';
  if (mUpper.includes('SM-G980') || mUpper.includes('SM-G981')) return 'Samsung Galaxy S20';
  if (mUpper.includes('SM-G780') || mUpper.includes('SM-G781')) return 'Samsung Galaxy S20 FE';
  if (mUpper.includes('SM-G975')) return 'Samsung Galaxy S10+';
  if (mUpper.includes('SM-G973') || mUpper.includes('GALAXY S10')) return 'Samsung Galaxy S10';
  if (mUpper.includes('SM-G970')) return 'Samsung Galaxy S10e';
  if (mUpper.includes('SM-G965')) return 'Samsung Galaxy S9+';
  if (mUpper.includes('SM-G960')) return 'Samsung Galaxy S9';
  if (mUpper.includes('SM-G955')) return 'Samsung Galaxy S8+';
  if (mUpper.includes('SM-G950')) return 'Samsung Galaxy S8';

  // 8. Samsung Seria Note
  if (mUpper.includes('SM-N985') || mUpper.includes('SM-N986')) return 'Samsung Galaxy Note 20 Ultra';
  if (mUpper.includes('SM-N980') || mUpper.includes('SM-N981')) return 'Samsung Galaxy Note 20';
  if (mUpper.includes('SM-N975') || mUpper.includes('SM-N976')) return 'Samsung Galaxy Note 10+';
  if (mUpper.includes('SM-N970') || mUpper.includes('SM-N971')) return 'Samsung Galaxy Note 10';
  if (mUpper.includes('SM-N960')) return 'Samsung Galaxy Note 9';
  if (mUpper.includes('SM-N950')) return 'Samsung Galaxy Note 8';

  // 9. Fallback dacă conține brand
  if (/(galaxy|redmi|poco|pixel|legion|tab|xperia|motorola|huawei|xiaomi|samsung|lenovo|oppo|vivo|oneplus|honor|realme)/i.test(m)) {
    return m;
  }

  return m.replace(/\s+[0-9A-Za-z]{6,12}$/, '').trim() || 'Dispozitiv Android';
}

// Obține sau creează dispozitiv
async function getOrCreateDevice(deviceId, deviceInfo = {}, req = null) {
  if (!deviceId) return null;
  deviceInfo = deviceInfo || {};
  const ip = req ? (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim() : '';

  let rawModel = '';
  let appVersion = '';

  if (typeof deviceInfo === 'string') {
    const parts = deviceInfo.split(/[\u00b7•|]/).map(s => s.trim());
    rawModel = parts[0] || '';
    if (parts[2]) appVersion = parts[2].replace(/^v/i, '');
  } else if (typeof deviceInfo === 'object') {
    rawModel = deviceInfo.model || deviceInfo.device_model || '';
    appVersion = deviceInfo.app_version || '';
  }

  if (!rawModel && req && req.body) {
    if (typeof req.body.device_info === 'string') {
      const parts = req.body.device_info.split(/[\u00b7•|]/).map(s => s.trim());
      rawModel = parts[0] || '';
    }
    rawModel = rawModel || req.body.model || req.body.device_model || '';
    appVersion = appVersion || req.body.app_version || '';
  }

  const resolvedModel = resolveDeviceModel(rawModel);

  // Verifică dacă există
  const existing = await dbQuery('SELECT * FROM devices WHERE device_id = $1', [deviceId]);
  if (existing.rows.length > 0) {
    const dev = existing.rows[0];
    const finalModel = (resolvedModel && resolvedModel !== 'Dispozitiv Android') ? resolvedModel : (dev.model || resolvedModel);
    await dbQuery(
      'UPDATE devices SET last_seen = NOW(), ip = COALESCE(NULLIF($2, \'\'), ip), model = COALESCE(NULLIF($3, \'\'), model), app_version = COALESCE(NULLIF($4, \'\'), app_version) WHERE device_id = $1',
      [deviceId, ip, finalModel, appVersion]
    );
    return dev;
  }

  // Înregistrează dispozitiv nou
  await dbQuery(
    'INSERT INTO devices (device_id, model, app_version, ip, status, created_at, last_seen) VALUES ($1, $2, $3, $4, \'active\', NOW(), NOW())',
    [deviceId, resolvedModel, appVersion, ip]
  );

  // Acordă automat trial de 7 zile pentru dispozitiv nou
  const trialExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await dbQuery(
    'INSERT INTO subscriptions (device_id, valid_until, radar_valid_until, cancel_valid_until, is_trial, plan_name, updated_at) VALUES ($1, $2, $2, $2, TRUE, \'Trial 7 Zile\', NOW()) ON CONFLICT (device_id) DO NOTHING',
    [deviceId, trialExpires]
  );

  const res = await dbQuery('SELECT * FROM devices WHERE device_id = $1', [deviceId]);
  return res.rows[0];
}

// Obține configurările din app_config ca obiect
async function getAppConfig() {
  const res = await dbQuery('SELECT key, value FROM app_config');
  const cfg = {};
  for (const row of res.rows) {
    cfg[row.key] = row.value;
  }
  return cfg;
}

// Salvează sau actualizează o cheie în app_config
async function setAppConfigKey(key, value) {
  await dbQuery(
    'INSERT INTO app_config (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()',
    [key, String(value)]
  );
}

// ============================================================================
// MOTOR PROPRIU SHS: CLIENȚI (NEON DB), AEROPORT CHIȘINĂU LIVE & EVENIMENTE
// ============================================================================

function normalizeMoldovaPhone(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('3730') && digits.length === 12) {
    digits = '373' + digits.slice(4);
  }
  if (digits.length === 9 && digits.startsWith('0')) {
    digits = '373' + digits.slice(1);
  } else if (digits.length === 8) {
    digits = '373' + digits;
  }
  return '+' + digits;
}

function mapLegacyTagKey(k) {
  const clean = String(k || '').trim();
  const low = clean.toLowerCase();
  if (low === 'client bun' || low === 'fără probleme' || low === 'fara probleme') return 'ok';
  if (low === 'bacșiș' || low === 'bacsis') return 'plus';
  if (low === 'problematic') return 'rude';
  if (low === 'nu răspunde' || low === 'nu raspunde') return 'noshow';
  return clean;
}

async function migrateKvClientsToSql() {
  try {
    const kvRes = await dbQuery("SELECT data FROM kv WHERE name = 'clients'");
    if (!kvRes.rows.length || !kvRes.rows[0].data) return;
    const kvClients = kvRes.rows[0].data;

    const allExistingRes = await dbQuery('SELECT * FROM clients');
    const existingMap = new Map();
    for (const row of allExistingRes.rows) {
      existingMap.set(row.phone, row);
    }

    let migrated = 0;

    for (const [rawKey, val] of Object.entries(kvClients)) {
      if (!val || typeof val !== 'object') continue;
      const phone = normalizeMoldovaPhone(rawKey);
      if (!phone || phone.length < 9 || phone.length > 15) continue;

      const rawTags = val.tags && typeof val.tags === 'object' ? val.tags : {};
      const rawUserTags = val.userTags && typeof val.userTags === 'object' ? val.userTags : {};
      const rawReviews = Array.isArray(val.reviews) ? val.reviews : [];

      if (Object.keys(rawTags).length === 0 && rawReviews.length === 0) continue;

      const mappedTags = {};
      for (const [tk, cnt] of Object.entries(rawTags)) {
        const mk = mapLegacyTagKey(tk);
        const n = Number(cnt) || 0;
        if (mk && n > 0) mappedTags[mk] = Math.max(mappedTags[mk] || 0, n);
      }

      const mappedUserTags = {};
      for (const [devId, arr] of Object.entries(rawUserTags)) {
        if (Array.isArray(arr) && arr.length > 0) {
          mappedUserTags[devId] = [...new Set(arr.map(mapLegacyTagKey).filter(Boolean))];
        }
      }

      if (!existingMap.has(phone)) {
        await dbQuery(
          'INSERT INTO clients (phone, tags, user_tags, reviews, updated_at) VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, NOW()) ON CONFLICT (phone) DO NOTHING',
          [phone, JSON.stringify(mappedTags), JSON.stringify(mappedUserTags), JSON.stringify(rawReviews)]
        );
        existingMap.set(phone, { phone, tags: mappedTags, user_tags: mappedUserTags, reviews: rawReviews });
        migrated++;
      } else {
        const ex = existingMap.get(phone);
        const exTags = ex.tags || {};
        const exUserTags = ex.user_tags || {};
        const exReviews = Array.isArray(ex.reviews) ? ex.reviews : [];

        let changed = false;
        const mergedTags = { ...exTags };
        for (const [k, v] of Object.entries(mappedTags)) {
          if (!mergedTags[k]) {
            mergedTags[k] = v;
            changed = true;
          }
        }
        const mergedUserTags = { ...exUserTags };
        for (const [k, v] of Object.entries(mappedUserTags)) {
          if (!mergedUserTags[k]) {
            mergedUserTags[k] = v;
            changed = true;
          }
        }
        const seenTexts = new Set(exReviews.map(r => (r.text || '').trim()));
        const mergedReviews = [...exReviews];
        for (const r of rawReviews) {
          const t = (r && r.text ? String(r.text) : '').trim();
          if (t && !seenTexts.has(t)) {
            seenTexts.add(t);
            mergedReviews.push(r);
            changed = true;
          }
        }
        if (changed) {
          await dbQuery(
            'UPDATE clients SET tags = $2::jsonb, user_tags = $3::jsonb, reviews = $4::jsonb WHERE phone = $1',
            [phone, JSON.stringify(mergedTags), JSON.stringify(mergedUserTags), JSON.stringify(mergedReviews)]
          );
          existingMap.set(phone, { phone, tags: mergedTags, user_tags: mergedUserTags, reviews: mergedReviews });
        }
      }
    }
    if (migrated > 0) {
      console.log(`[CLIENTS MIGRATION] ${migrated} clienți restaurați în tabela SQL clients.`);
    }
  } catch (err) {
    console.error('[CLIENTS MIGRATION ERROR]', err.message);
  }
}

async function recordContestClient(deviceId, rawPhone) {
  try {
    if (!deviceId || deviceId === 'unknown' || !rawPhone) return;
    const phone = normalizeMoldovaPhone(rawPhone);
    if (!phone || phone.length < 9) return;

    const kvRes = await dbQuery("SELECT data FROM kv WHERE name = 'contest_drivers'");
    const drivers = (kvRes.rows.length > 0 && kvRes.rows[0].data && typeof kvRes.rows[0].data === 'object')
      ? kvRes.rows[0].data
      : {};

    if (!drivers[deviceId]) {
      drivers[deviceId] = { clients: [], last_updated: new Date().toISOString() };
    }
    if (!Array.isArray(drivers[deviceId].clients)) {
      drivers[deviceId].clients = [];
    }
    if (!drivers[deviceId].clients.includes(phone)) {
      drivers[deviceId].clients.push(phone);
      drivers[deviceId].last_updated = new Date().toISOString();
      await dbQuery(
        "INSERT INTO kv (name, data, updated_at) VALUES ('contest_drivers', $1::jsonb, NOW()) ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()",
        [JSON.stringify(drivers)]
      );
    }
  } catch (err) {
    console.error('[CONTEST RECORD ERROR]', err.message);
  }
}

const KNOWN_AIRPORT_IATAS = new Set([
  'IST', 'SAW', 'OTP', 'BBU', 'FCO', 'CIA', 'MXP', 'BGY', 'LIN', 'LTN', 'LGW', 'STN',
  'LHR', 'MUC', 'FRA', 'VIE', 'WAW', 'WMI', 'BCN', 'TLV', 'PRG', 'BLQ', 'VCE', 'TSF',
  'CDG', 'ORY', 'BVA', 'NCE', 'MAD', 'VLC', 'LIS', 'DUB', 'ATH', 'AYT', 'HRG', 'SSH',
  'DXB', 'BUD', 'BER', 'DTM', 'EIN', 'BRU', 'CRL', 'TRN', 'PSA', 'NAP', 'CTA', 'BRI',
  'VRN', 'FLR', 'GOA', 'ZRH', 'GVA', 'AMS', 'CPH', 'LCA', 'HER', 'BOJ', 'VAR', 'SOF',
  'RMI', 'PMO', 'AHO', 'IAS', 'CLJ'
]);

const RO_MONTHS = {
  ian: 1, ianuarie: 1,
  feb: 2, februarie: 2,
  mar: 3, martie: 3,
  apr: 4, aprilie: 4,
  mai: 5,
  iun: 6, iunie: 6,
  iul: 7, iulie: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, septembrie: 9,
  oct: 10, octombrie: 10,
  noi: 11, nov: 11, noiembrie: 11,
  dec: 12, decembrie: 12
};

function getChisinauNowParts() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Chisinau',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute)
  };
}

function getChisinauOffsetIso(year, month, day) {
  try {
    const probe = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const tzName = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Chisinau',
      timeZoneName: 'longOffset'
    }).formatToParts(probe).find(p => p.type === 'timeZoneName')?.value || 'GMT+02:00';
    const m = tzName.match(/([+-]\d{2}:\d{2})/);
    return m ? m[1] : '+02:00';
  } catch (e) {
    return '+02:00';
  }
}

function chisinauEpochMs(year, month, day, hour, minute) {
  const pad = n => String(n).padStart(2, '0');
  const off = getChisinauOffsetIso(year, month, day);
  return new Date(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00${off}`).getTime();
}

function formatEpochChisinau(epochMs) {
  const fp = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Chisinau',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(epochMs));
  const fm = {};
  for (const p of fp) fm[p.type] = p.value;
  return `${fm.year}-${fm.month}-${fm.day} ${fm.hour}:${fm.minute}`;
}

function parseAvionioRows(html, nowParts) {
  const rowRe = /<tr class="tt-row([^"]*)">([\s\S]*?)<\/tr>/g;
  const out = [];
  const now = Date.now();
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    const cls = m[1] || '';
    if (cls.includes('tt-child') || cls.includes('tt-hide')) continue;
    const row = m[2];
    const getTd = (c) => {
      const r = row.match(new RegExp(`<td class="[^"]*\\b${c}\\b[^"]*">([\\s\\S]*?)<\\/td>`));
      return r ? r[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
    };
    const schedTime = getTd('tt-t');
    const dateRaw = getTd('tt-d');
    const iata = getTd('tt-i').toUpperCase();
    const city = getTd('tt-ap');
    const rawFl = getTd('tt-f').replace(/\s+/g, '');
    const flight = rawFl.replace(/^([A-Z0-9]{2})(\d+)$/i, '$1 $2').toUpperCase();
    const statusRaw = getTd('tt-s');

    if (!/^\d{2}:\d{2}$/.test(schedTime) || !flight) continue;

    let year = nowParts.year;
    let month = nowParts.month;
    let day = nowParts.day;
    const dm = dateRaw.toLowerCase().match(/(\d{1,2})\s+([a-zăâîșț]+)/);
    if (dm) {
      day = Number(dm[1]);
      month = RO_MONTHS[dm[2].replace(/\./g, '')] || month;
      if (nowParts.month === 12 && month === 1) year += 1;
      else if (nowParts.month === 1 && month === 12) year -= 1;
    }

    const [sh, sm] = schedTime.split(':').map(Number);
    let finalEpoch = chisinauEpochMs(year, month, day, sh, sm);
    let approx = false;
    let delayed = cls.includes('warn') || cls.includes('delayed') || /întârz|delayed/i.test(statusRaw);
    let status = '';

    const timeInStatus = statusRaw.match(/(\d{2}):(\d{2})/);
    if (cls.includes('landed') || /aterizat|landed/i.test(statusRaw)) {
      status = 'landed';
      if (timeInStatus) {
        let lEpoch = chisinauEpochMs(year, month, day, Number(timeInStatus[1]), Number(timeInStatus[2]));
        if (lEpoch - finalEpoch > 12 * 3600 * 1000) lEpoch -= 24 * 3600 * 1000;
        if (finalEpoch - lEpoch > 12 * 3600 * 1000) lEpoch += 24 * 3600 * 1000;
        finalEpoch = lEpoch;
      }
    } else if (cls.includes('canceled') || cls.includes('cancelled') || /anulat|cancel/i.test(statusRaw)) {
      status = 'cancelled';
    } else if (timeInStatus && /estimat|expected|en-route/i.test(statusRaw)) {
      let eEpoch = chisinauEpochMs(year, month, day, Number(timeInStatus[1]), Number(timeInStatus[2]));
      if (eEpoch - finalEpoch > 12 * 3600 * 1000) eEpoch -= 24 * 3600 * 1000;
      if (finalEpoch - eEpoch > 12 * 3600 * 1000) eEpoch += 24 * 3600 * 1000;
      if (eEpoch - finalEpoch >= 15 * 60 * 1000) delayed = true;
      finalEpoch = eEpoch;
      if (finalEpoch < now - 10 * 60 * 1000) {
        status = 'landed';
        approx = false;
      } else {
        approx = true;
        if (finalEpoch - now <= 4 * 3600 * 1000) status = 'en-route';
      }
    } else if (finalEpoch < now - 15 * 60 * 1000) {
      status = 'landed';
    } else if (cls.includes('enroute')) {
      status = 'en-route';
    }

    const timeFormatted = formatEpochChisinau(finalEpoch);
    const fromVal = KNOWN_AIRPORT_IATAS.has(iata) ? iata : (city || iata);

    out.push({
      flight,
      from: fromVal,
      time: timeFormatted,
      status,
      approx,
      delayed,
      _iata: iata,
      _epoch: finalEpoch
    });
  }
  return out;
}

async function fetchChisinauAirportFlights() {
  const fetchFn = typeof fetch === 'function' ? fetch : (await import('node-fetch')).default;
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };
  const nowParts = getChisinauNowParts();
  let all = [];

  try {
    const curRes = await fetchFn('https://www.avionio.com/widget/ro/rmo/arrivals', {
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (curRes.ok) {
      const curHtml = await curRes.text();
      all = parseAvionioRows(curHtml, nowParts);
      const prevM = curHtml.match(/class="prev-flights[^"]*"[^>]*data-ts="(\d+)"/);
      if (prevM) {
        try {
          const prevRes = await fetchFn(`https://www.avionio.com/widget/ro/rmo/arrivals?ts=${prevM[1]}&page=-1`, {
            headers,
            signal: AbortSignal.timeout(7000)
          });
          if (prevRes.ok) {
            const prevHtml = await prevRes.text();
            all = parseAvionioRows(prevHtml, nowParts).concat(all);
          }
        } catch (e) {}
      }
    }
  } catch (err) {
    console.error('[AIRPORT AVIONIO ERROR]', err.message);
  }

  // Fallback secundar FlightStats dacă Avionio nu răspunde
  if (all.length === 0) {
    try {
      const fsRes = await fetchFn('https://www.flightstats.com/v2/flight-tracker/arrivals/RMO', {
        headers,
        signal: AbortSignal.timeout(8000)
      });
      if (fsRes.ok) {
        const fsHtml = await fsRes.text();
        const nextM = fsHtml.match(/__NEXT_DATA__\s*=\s*(\{[\s\S]*?\});__NEXT_LOADED_PAGES__/);
        if (nextM) {
          const parsed = JSON.parse(nextM[1]);
          const list = parsed?.props?.initialState?.flightTracker?.route?.flights || [];
          const pad = n => String(n).padStart(2, '0');
          const datePrefix = `${nowParts.year}-${pad(nowParts.month)}-${pad(nowParts.day)}`;
          for (const item of list) {
            const t24 = item?.arrivalTime?.time24;
            const iata = (item?.airport?.fs || '').toUpperCase();
            const city = item?.airport?.city || iata;
            const fl = `${item?.carrier?.fs || ''} ${item?.carrier?.flightNumber || ''}`.trim();
            if (!t24 || !fl) continue;
            const [hh, mm] = t24.split(':').map(Number);
            const ep = chisinauEpochMs(nowParts.year, nowParts.month, nowParts.day, hh, mm);
            all.push({
              flight: fl,
              from: KNOWN_AIRPORT_IATAS.has(iata) ? iata : city,
              time: `${datePrefix} ${t24}`,
              status: ep < Date.now() - 10 * 60 * 1000 ? 'landed' : '',
              approx: false,
              delayed: false,
              _iata: iata,
              _epoch: ep
            });
          }
        }
      }
    } catch (err) {
      console.error('[AIRPORT FALLBACK ERROR]', err.message);
    }
  }

  const seenFlight = new Set();
  const seenOriginSlot = new Set();
  const now = Date.now();
  const filtered = [];

  for (const f of all) {
    const fKey = `${f.flight}_${f.time.slice(0, 13)}`;
    const oKey = `${f._iata}_${f.time}`;
    if (seenFlight.has(fKey) || seenOriginSlot.has(oKey)) continue;
    seenFlight.add(fKey);
    seenOriginSlot.add(oKey);

    if (now - f._epoch > 2.5 * 3600 * 1000) continue;
    if (f._epoch - now > 18 * 3600 * 1000) continue;

    const { _iata, _epoch, ...clean } = f;
    filtered.push(clean);
  }

  filtered.sort((a, b) => a.time.localeCompare(b.time));
  return filtered;
}

// Evidența live a șoferilor SHS la Aeroport & Coada pe tarife (Econom / Confort / Confort+)
const airportPings = new Map(); // deviceId -> timestampMs
const airportTaxiReadings = {
  econom: [],
  comfort: [],
  comfortplus: []
};

function recordTaxiQueuePayload(deviceId, body) {
  const now = Date.now();
  const dev = (deviceId || 'driver').trim();
  const items = [];

  if (body && Array.isArray(body.readings)) {
    for (const r of body.readings) {
      if (r && r.tariff) items.push(r);
    }
  } else if (body && body.tariff) {
    items.push(body);
  }

  for (const r of items) {
    const t = String(r.tariff || '').toLowerCase();
    if (!airportTaxiReadings[t]) continue;
    airportTaxiReadings[t] = airportTaxiReadings[t].filter(
      x => x.deviceId !== dev && (now - x.ts) < 90 * 60 * 1000
    );
    airportTaxiReadings[t].unshift({
      deviceId: dev,
      cars_from: r.place_from != null ? Number(r.place_from) : (r.cars_from != null ? Number(r.cars_from) : null),
      cars_to: r.place_to != null ? Number(r.place_to) : (r.cars_to != null ? Number(r.cars_to) : null),
      wait_min: r.wait_min != null ? Number(r.wait_min) : null,
      ts: now
    });
  }
}

function getTaxiQueueSummary() {
  const now = Date.now();
  const out = { econom: null, comfort: null, comfortplus: null };
  for (const t of ['econom', 'comfort', 'comfortplus']) {
    const valid = airportTaxiReadings[t].filter(x => (now - x.ts) < 90 * 60 * 1000);
    airportTaxiReadings[t] = valid;
    if (valid.length > 0) {
      const latest = valid[0];
      out[t] = {
        cars_from: latest.cars_from,
        cars_to: latest.cars_to,
        wait_min: latest.wait_min,
        age_min: Math.max(0, Math.round((now - latest.ts) / 60000)),
        drivers: valid.length
      };
    }
  }
  return out;
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function countActiveAirportDrivers() {
  const now = Date.now();
  const activeSet = new Set();
  for (const [devId, ts] of airportPings.entries()) {
    if (now - ts < 30 * 60 * 1000) activeSet.add(devId);
    else airportPings.delete(devId);
  }
  try {
    const gpsRes = await dbQuery(`
      SELECT device_id, lat, lng
      FROM devices
      WHERE lat IS NOT NULL AND lng IS NOT NULL
        AND location_updated_at > NOW() - INTERVAL '30 minutes'
    `);
    for (const row of gpsRes.rows) {
      if (haversineMeters(Number(row.lat), Number(row.lng), 46.935, 28.933) <= 1200) {
        activeSet.add(row.device_id);
      }
    }
  } catch (e) {}
  return activeSet.size;
}

// Geocodare & Capacități Săli de Concerte / Evenimente Chișinău
const CHISINAU_VENUES = [
  { re: /arena\s*chi[sș]in[aă]u|chisinau\s*arena/i, name: 'Arena Chișinău', lat: 47.0789, lon: 28.8758, people: 4000 },
  { re: /palatul\s*na[tț]ional|nicolae\s*sulac/i, name: 'Palatul Național „Nicolae Sulac”', lat: 47.0247, lon: 28.8318, people: 1800 },
  { re: /palatul\s*republicii/i, name: 'Palatul Republicii', lat: 47.0244, lon: 28.8282, people: 900 },
  { re: /maria\s*bie[sș]u|oper[aă]\s*[sș]i\s*balet|оперы\s*и\s*балета/i, name: 'Teatrul Național de Operă și Balet „Maria Bieșu”', lat: 47.0260, lon: 28.8301, people: 1200 },
  { re: /mihai\s*eminescu|михая\s*эминеску/i, name: 'Teatrul Național „Mihai Eminescu”', lat: 47.0217, lon: 28.8355, people: 450 },
  { re: /ionesco|ионеско/i, name: 'Teatrul „Eugene Ionesco”', lat: 47.0118, lon: 28.8492, people: 350 },
  { re: /cehov|чехов/i, name: 'Teatrul Dramatic „A. P. Cehov”', lat: 47.0227, lon: 28.8375, people: 450 },
  { re: /luceaf[aă]rul|лучафэрул/i, name: 'Teatrul „Luceafărul”', lat: 47.0209, lon: 28.8384, people: 400 },
  { re: /geneza\s*art/i, name: 'Teatrul „Geneza Art”', lat: 47.0378, lon: 28.8594, people: 250 },
  { re: /f[aă]r[aă]\s*nume|ginta\s*latin[aă]/i, name: 'Teatrul Fără Nume („Ginta Latină”)', lat: 47.0222, lon: 28.8256, people: 350 },
  { re: /strada\s*trandafirilor|улицы\s*роз|хармелин/i, name: 'Teatrul „De pe Strada Trandafirilor”', lat: 46.9964, lon: 28.8576, people: 300 },
  { re: /satiricus|caragiale|сатирикус/i, name: 'Teatrul „Satiricus I. L. Caragiale”', lat: 47.0211, lon: 28.8364, people: 400 },
  { re: /licurici|ликурич/i, name: 'Teatrul „Licurici”', lat: 47.0241, lon: 28.8266, people: 300 },
  { re: /teatrul\s*verde|зелёный\s*театр/i, name: 'Teatrul Verde', lat: 47.0168, lon: 28.8143, people: 5000 },
  { re: /zimbru|зимбру/i, name: 'Stadionul Zimbru', lat: 46.9803, lon: 28.8679, people: 6000 },
  { re: /moldexpo|молдэкспо/i, name: 'CIE Moldexpo', lat: 47.0226, lon: 28.8038, people: 2000 },
  { re: /sala\s*cu\s*org[aă]|органный\s*зал/i, name: 'Sala cu Orgă', lat: 47.0218, lon: 28.8359, people: 500 },
  { re: /odeon|filarmonica|одеон/i, name: 'Centrul Cultural Odeon', lat: 47.0207, lon: 28.8388, people: 400 },
  { re: /pman|marii\s*adun[aă]ri|pia[tț]a\s*central|maratonul\s*de\s*cr[aă]ciun/i, name: 'Piața Marii Adunări Naționale', lat: 47.0245, lon: 28.8324, people: 5000 },
  { re: /studio\s*night/i, name: 'Studio Night Club', lat: 47.0215, lon: 28.8340, people: 400 },
  { re: /sensi/i, name: 'Sensi Bar & Café', lat: 47.0285, lon: 28.8335, people: 250 },
  { re: /satul\s*german/i, name: 'Satul German Arena', lat: 46.9535, lon: 28.9125, people: 800 },
  { re: /beraria\s*chi[sș]in[aă]u|ber[aă]ria/i, name: 'Berăria Chișinău', lat: 47.0156, lon: 28.8497, people: 350 }
];

const NON_CHISINAU_RE = /\b(b[aă]l[tț]i|ungheni|cahul|orhei|soroca|comrat|edine[tț]|h[iî]nce[sș]ti|c[aă]u[sș]eni|str[aă][sș]eni|criuleni|ialoveni|anenii\s*noi|nisporeni|c[aă]l[aă]ra[sș]i|telene[sș]ti|flore[sș]ti|drochia|r[iî][sș]cani|glodeni|f[aă]le[sș]ti|s[iî]ngerei|rezina|[sș]old[aă]ne[sș]ti|dub[aă]sari|[sș]tefan\s*vod[aă]|cimi[sș]lia|leova|cantemir|taraclia|vulc[aă]ne[sș]ti|cead[iî]r|briceni|ocni[tț]a|dondu[sș]eni|tiraspol|bender|coste[sș]ti|bucure[sș]ti|ia[sș]i|cluj|timi[sș]oara|bra[sș]ov|odessa|odesa)\b/i;

function resolveChisinauVenue(placeRaw, titleRaw, catSlug) {
  const combined = `${placeRaw || ''} ${titleRaw || ''}`;
  for (const v of CHISINAU_VENUES) {
    if (v.re.test(combined)) return { ...v, matched: true };
  }
  const defaultPeople = catSlug === 'concerte' ? 700 : (catSlug === 'sport' ? 1500 : (catSlug === 'party' ? 350 : 300));
  return {
    name: placeRaw || 'Chișinău',
    lat: 47.0245,
    lon: 28.8322,
    people: defaultPeople,
    matched: false
  };
}

function stableEventId(key) {
  const h = crypto.createHash('md5').update(key).digest();
  return (h.readUInt32BE(0) & 0x3fffffff) || 1;
}

async function fetchChisinauEvents() {
  const fetchFn = typeof fetch === 'function' ? fetch : (await import('node-fetch')).default;
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };
  const events = [];
  const seenTitleDay = new Set();
  const seenVenueSlot = new Set();
  const now = Date.now();
  const maxFuture = now + 21 * 24 * 3600 * 1000;

  // 0. Evenimente personalizate din Neon DB (dacă există)
  try {
    const customRes = await dbQuery(
      "SELECT * FROM custom_events WHERE ends_ms > $1 AND status <> 'deleted' ORDER BY starts_ms ASC",
      [now - 15 * 60 * 1000]
    );
    for (const r of customRes.rows) {
      events.push({
        id: Number(r.id) + 100000,
        title: r.title,
        place: r.place || 'Chișinău',
        lat: r.lat != null ? Number(r.lat) : 47.0245,
        lon: r.lon != null ? Number(r.lon) : 28.8322,
        starts: Number(r.starts_ms),
        ends: Number(r.ends_ms),
        people: r.people != null ? Number(r.people) : 500,
        note: r.note || '',
        status: r.status || 'active'
      });
    }
  } catch (e) {}

  // 1. Fest.md (Concerte, Sport, Spectacole, Party în Chișinău)
  const cats = [
    { slug: 'concerte', label: 'Concert', durMin: 150 },
    { slug: 'sport', label: 'Sport', durMin: 150 },
    { slug: 'spectacole', label: 'Spectacol', durMin: 130 },
    { slug: 'party', label: 'Party', durMin: 210 }
  ];

  await Promise.all(cats.map(async (c) => {
    try {
      const resp = await fetchFn(`https://fest.md/ro/evenimente/${c.slug}`, {
        headers,
        signal: AbortSignal.timeout(8000)
      });
      if (!resp.ok) return;
      const html = await resp.text();
      const itemRe = /<div class="block-item[^"]*">([\s\S]*?)<div class="clear"><\/div><\/div>/g;
      let m;
      while ((m = itemRe.exec(html)) !== null) {
        const b = m[1];
        const titleM = b.match(/<a class="title"[^>]*>([\s\S]*?)<\/a>/);
        const dateM = b.match(/icon-calendar"><\/span><span[^>]*>([\s\S]*?)<\/span>/);
        const placeM = b.match(/icon-pinpoint"><\/span><a[^>]*>([\s\S]*?)<\/a>/);
        if (!titleM || !dateM) continue;

        const title = titleM[1].replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&').trim();
        const placeRaw = placeM ? placeM[1].replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&').trim() : '';
        const dateStr = dateM[1].replace(/<[^>]+>/g, '').trim();

        if (NON_CHISINAU_RE.test(title) || NON_CHISINAU_RE.test(placeRaw)) continue;

        const dm = dateStr.toLowerCase().match(/(\d{1,2})\s+([a-zăâîșț]+)\s+(\d{4})(?:,\s*(\d{1,2}):(\d{2}))?/);
        if (!dm) continue;
        const day = Number(dm[1]);
        const month = RO_MONTHS[dm[2]] || 1;
        const year = Number(dm[3]);
        const hour = dm[4] !== undefined ? Number(dm[4]) : 19;
        const minute = dm[5] !== undefined ? Number(dm[5]) : 0;

        const starts = chisinauEpochMs(year, month, day, hour, minute);
        const ends = starts + c.durMin * 60 * 1000;
        if (ends < now - 15 * 60 * 1000 || starts > maxFuture) continue;

        const venue = resolveChisinauVenue(placeRaw, title, c.slug);
        const titleKey = `${title.toLowerCase().replace(/[^a-z0-9ăâîșțа-яё]/gi, '').slice(0, 24)}_${year}-${month}-${day}`;
        const slotKey = venue.matched ? `${venue.lat.toFixed(4)}_${venue.lon.toFixed(4)}_${Math.round(starts / 1800000)}` : null;

        if (seenTitleDay.has(titleKey) || (slotKey && seenVenueSlot.has(slotKey))) continue;
        seenTitleDay.add(titleKey);
        if (slotKey) seenVenueSlot.add(slotKey);

        events.push({
          id: stableEventId(titleKey),
          title,
          place: placeRaw || venue.name,
          lat: venue.lat,
          lon: venue.lon,
          starts,
          ends,
          people: venue.people,
          note: c.label,
          status: 'active'
        });
      }
    } catch (e) {}
  }));

  // 2. iTicket.md (Concerte mari, Arena Chișinău, Palatul Național, Sport, Teatre)
  try {
    const itResp = await fetchFn('https://iticket.md/ro/events', {
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (itResp.ok) {
      const itHtml = await itResp.text();
      const chunks = itHtml.split('<div class="card">').slice(1);
      for (const ch of chunks) {
        const nameM = ch.match(/<meta itemprop="name" content="([^"]+)"/);
        const startM = ch.match(/<meta itemprop="startDate" content="([^"]+)"/);
        const endM = ch.match(/<meta itemprop="endDate" content="([^"]+)"/);
        const locM = ch.match(/<div class="location">([\s\S]*?)<\/div>/);
        const catM = ch.match(/<div class="card-category">([\s\S]*?)<\/div>/);
        if (!nameM || !startM) continue;

        const title = nameM[1].replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&').trim();
        const placeRaw = locM ? locM[1].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').trim() : '';
        const catRaw = catM ? catM[1].replace(/<[^>]+>/g, '').trim() : 'Eveniment';

        if (NON_CHISINAU_RE.test(title) || NON_CHISINAU_RE.test(placeRaw)) continue;
        if (!/concert|teatr|sport|festival|stand|show|spectacol|party/i.test(catRaw)) continue;
        if (/atelier|master[\s-]*klass|мастер[\s-]*класс|curs\s+de|gr[aă]dina\s+zoologic/i.test(title)) continue;

        const starts = new Date(startM[1]).getTime();
        const rawEnd = endM ? new Date(endM[1]).getTime() : (starts + 150 * 60 * 1000);
        if (isNaN(starts) || (rawEnd - starts > 30 * 3600 * 1000)) continue;
        const ends = (rawEnd > starts && rawEnd - starts <= 8 * 3600 * 1000) ? rawEnd : (starts + 150 * 60 * 1000);

        if (ends < now - 15 * 60 * 1000 || starts > maxFuture) continue;

        const venue = resolveChisinauVenue(placeRaw, title, /concert/i.test(catRaw) ? 'concerte' : 'spectacole');
        const dtStr = formatEpochChisinau(starts).slice(0, 10);
        const titleKey = `${title.toLowerCase().replace(/[^a-z0-9ăâîșțа-яё]/gi, '').slice(0, 24)}_${dtStr}`;
        const slotKey = venue.matched ? `${venue.lat.toFixed(4)}_${venue.lon.toFixed(4)}_${Math.round(starts / 1800000)}` : null;

        if (seenTitleDay.has(titleKey) || (slotKey && seenVenueSlot.has(slotKey))) continue;
        seenTitleDay.add(titleKey);
        if (slotKey) seenVenueSlot.add(slotKey);

        events.push({
          id: stableEventId(titleKey),
          title,
          place: placeRaw || venue.name,
          lat: venue.lat,
          lon: venue.lon,
          starts,
          ends,
          people: venue.people,
          note: catRaw,
          status: 'active'
        });
      }
    }
  } catch (e) {}

  events.sort((a, b) => a.starts - b.starts);
  return events;
}

// API ROUTES - PENTRU APLICAȚIA ANDROID (SHS)
// ============================================================================

// 1. Verificare Licență & Abonament (Server-Side Enforcement)
app.post(['/api/check-license', '/api/license/check'], async (req, res) => {
  const deviceId = (req.body.device_id || '').trim();
  if (!deviceId) return res.json({ ok: false, valid: false, message: 'Lipsă device_id' });

  const dev = await getOrCreateDevice(deviceId, req.body.device_info || req.body, req);
  const isBlocked = dev && dev.status === 'blocked';

  // Verifică abonamentul în tabela subscriptions cu module separate
  const subRes = await dbQuery('SELECT * FROM subscriptions WHERE device_id = $1', [deviceId]);
  const sub = subRes.rows.length > 0 ? subRes.rows[0] : null;

  const now = new Date();
  const radarUntil = sub && sub.radar_valid_until ? new Date(sub.radar_valid_until) : (sub && sub.valid_until ? new Date(sub.valid_until) : new Date(0));
  const cancelUntil = sub && sub.cancel_valid_until ? new Date(sub.cancel_valid_until) : (sub && sub.valid_until ? new Date(sub.valid_until) : new Date(0));

  const radarValid = !isBlocked && (radarUntil > now);
  const cancelValid = !isBlocked && (cancelUntil > now);
  const anyValid = radarValid || cancelValid;

  const cfg = await getAppConfig();

  let announcement = null;
  if (cfg.announcement_enabled === 'true' && cfg.announcement_text) {
    announcement = {
      id: 1,
      text: cfg.announcement_text,
      below_version: 999999
    };
  }

  res.json({
    ok: true,
    valid: radarValid,
    is_activated: radarValid,
    blocked: isBlocked,
    expires: radarUntil.toISOString(),
    plan_name: sub ? sub.plan_name : 'Niciunul',
    radar_active: radarValid,
    radar_expires_ms: radarUntil.getTime(),
    radar_expires: radarUntil.toISOString(),
    cancel_active: cancelValid,
    cancel_expires_ms: cancelUntil.getTime(),
    cancel_expires: cancelUntil.toISOString(),
    message: isBlocked ? "Dispozitiv blocat de administrator!" : (anyValid ? "OK" : "Abonament expirat!"),
    announcement: announcement,
    ts: Date.now()
  });
});

// 2. Cerere Trial Nou
app.post('/api/request-trial', async (req, res) => {
  const deviceId = (req.body.device_id || '').trim();
  if (!deviceId) return res.json({ ok: false, valid: false, message: 'Lipsă device_id' });

  const dev = await getOrCreateDevice(deviceId, req.body.device_info || req.body, req);
  const subRes = await dbQuery('SELECT * FROM subscriptions WHERE device_id = $1', [deviceId]);
  const sub = subRes.rows.length > 0 ? subRes.rows[0] : null;

  if (sub && sub.is_trial) {
    // A folosit deja trial-ul
    const now = new Date();
    const valid = dev.status !== 'blocked' && new Date(sub.valid_until) > now;
    return res.json({
      ok: false,
      valid: valid,
      is_activated: valid,
      blocked: dev.status === 'blocked',
      expires: new Date(sub.valid_until).toISOString(),
      message: 'Perioada de probă (trial) a fost deja utilizată!'
    });
  }

  // Acordă 7 zile trial
  const trialExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await dbQuery(`
    INSERT INTO subscriptions (device_id, valid_until, is_trial, plan_name, updated_at)
    VALUES ($1, $2, TRUE, 'Trial 7 Zile', NOW())
    ON CONFLICT (device_id) DO UPDATE SET valid_until = EXCLUDED.valid_until, is_trial = TRUE, updated_at = NOW()
  `, [deviceId, trialExpires]);

  res.json({
    ok: true,
    valid: true,
    is_activated: true,
    blocked: false,
    expires: trialExpires.toISOString(),
    message: 'Trial activat cu succes pentru 7 zile!'
  });
});

// 2.1. Activare Licență prin Cheie (Key Activation)
app.post(['/api/activate-device', '/api/license/activate'], async (req, res) => {
  try {
    const { device_id } = req.body;
    const cleanDev = (device_id || '').trim();

    if (!cleanDev) return res.status(400).json({ valid: false, message: 'Lipsește device_id' });

    await getOrCreateDevice(cleanDev, req.body.device_info || req.body, req);

    res.json({
      ok: false,
      valid: false,
      message: 'Activarea abonamentului se face prin administrator (@neki002 pe Telegram).'
    });
  } catch (err) {
    console.error('[ACTIVATE DEVICE ERROR]', err);
    res.status(500).json({ ok: false, valid: false, message: 'Eroare activare cheie: ' + err.message });
  }
});

// 3. Remote Config & Live UI Endpoint (Nume Butoane, Prețuri, Telegram)
app.get(['/api/app-config', '/api/app/config'], async (req, res) => {
  const cfg = await getAppConfig();
  res.json({
    latest_version_code: 52,
    latest_version_name: '2.6.9.25',
    update_url: 'https://shs-server.onrender.com/download/SHS_Final.apk',
    apk_url: 'https://shs-server.onrender.com/download/SHS_Final.apk',
    update_notes: 'Actualizare SHS 2.6.9.25: Abonamente Radar și Anulare afișate separat, descărcare update direct în aplicație, fix Accesibilitate la upgrade, buton Sing și Viteza Internet Live.',
    telegram: cfg.telegram_support_user || 'neki002',
    group_url: `https://t.me/${cfg.telegram_support_user || 'neki002'}`,
    shared_geocoder: true,
    // Live UI Dynamic Labels & Prices
    radar_button_title: cfg.radar_button_title || 'Radar',
    events_button_title: cfg.events_button_title || 'Evenimente',
    airport_button_title: cfg.airport_button_title || 'Aeroport',
    clients_button_title: cfg.clients_button_title || 'Verifică clienți',
    subscription_price_text: cfg.subscription_price_text || '99 lei',
    subscription_price_val: cfg.subscription_price_val || '99',
    telegram_buy_text: cfg.telegram_buy_text || '',
    telegram_support_text: cfg.telegram_support_text || '',
    announcement: (cfg.announcement_enabled === 'true' && cfg.announcement_text) ? {
      id: 1,
      text: cfg.announcement_text,
      below_version: 999999
    } : null
  });
});

// Helper intern: obține sumarul consolidat al unui client din Neon PostgreSQL
async function getClientSummaryFromDb(rawPhone, deviceId) {
  const phone = normalizeMoldovaPhone(rawPhone);
  const rawClean = String(rawPhone || '').replace(/[^\d+]/g, '');
  const digitsOnly = phone.replace(/\D/g, '');
  const last8 = digitsOnly.length >= 8 ? digitsOnly.slice(-8) : '';

  const res = await dbQuery(
    `SELECT * FROM clients
     WHERE phone = $1
        OR ($2 <> '' AND phone = $2)
        OR (LENGTH($3) = 8 AND LENGTH(phone) <= 13 AND RIGHT(phone, 8) = $3)
     ORDER BY updated_at DESC`,
    [phone, rawClean, last8]
  );

  if (res.rows.length === 0) {
    return { ok: true, phone, tags: {}, mine: [], reviews: [] };
  }

  const mergedTags = {};
  const mineSet = new Set();
  const seenTexts = new Set();
  const mergedReviews = [];

  for (const row of res.rows) {
    const rTags = row.tags && typeof row.tags === 'object' ? row.tags : {};
    for (const [k, cnt] of Object.entries(rTags)) {
      const mk = mapLegacyTagKey(k);
      const n = Number(cnt) || 0;
      if (mk && n > 0) {
        mergedTags[mk] = Math.max(mergedTags[mk] || 0, n);
      }
    }

    const uTags = row.user_tags && typeof row.user_tags === 'object' ? row.user_tags : {};
    if (deviceId && Array.isArray(uTags[deviceId])) {
      for (const ut of uTags[deviceId]) {
        const mk = mapLegacyTagKey(ut);
        if (mk) mineSet.add(mk);
      }
    }

    const rReviews = Array.isArray(row.reviews) ? row.reviews : [];
    for (const rev of rReviews) {
      if (!rev || !rev.text) continue;
      const txt = String(rev.text).trim();
      if (!txt || seenTexts.has(txt)) continue;
      seenTexts.add(txt);
      mergedReviews.push({
        text: txt,
        ts: rev.ts || new Date().toISOString(),
        mine: Boolean(rev.mine || (deviceId && rev.device_id === deviceId)),
        admin: Boolean(rev.admin)
      });
    }
  }

  return {
    ok: true,
    phone,
    tags: mergedTags,
    mine: [...mineSet],
    reviews: mergedReviews
  };
}

// 4. Verificare Client (Neon PostgreSQL cu normalizare numere MD 06x / +3736x)
app.post('/api/clients/check', async (req, res) => {
  try {
    const rawPhone = (req.body.phone || '').trim();
    const deviceId = (req.body.device_id || 'unknown').trim();
    const phone = normalizeMoldovaPhone(rawPhone);

    if (!phone) return res.json({ ok: false, message: 'Număr lipsă' });

    const summary = await getClientSummaryFromDb(rawPhone, deviceId);
    res.json(summary);
  } catch (err) {
    console.error('[CLIENTS CHECK ERROR]', err.message);
    res.json({ ok: true, phone: normalizeMoldovaPhone(req.body.phone), tags: {}, mine: [], reviews: [] });
  }
});

// 5. Etichetare Client (Salvare directă în Neon PostgreSQL)
app.post('/api/clients/tag', async (req, res) => {
  try {
    const rawPhone = (req.body.phone || '').trim();
    const tag = mapLegacyTagKey(req.body.tag || '');
    const on = req.body.on !== undefined ? !!req.body.on : (req.body.value !== false);
    const deviceId = (req.body.device_id || 'unknown').trim();
    const phone = normalizeMoldovaPhone(rawPhone);

    if (!phone || !tag) return res.json({ ok: false, message: 'Date incomplete' });

    const existingRes = await dbQuery('SELECT * FROM clients WHERE phone = $1', [phone]);
    const row = existingRes.rows.length > 0
      ? existingRes.rows[0]
      : { tags: {}, user_tags: {}, reviews: [] };

    const tags = (row.tags && typeof row.tags === 'object') ? { ...row.tags } : {};
    const userTags = (row.user_tags && typeof row.user_tags === 'object') ? { ...row.user_tags } : {};
    const reviews = Array.isArray(row.reviews) ? row.reviews : [];

    const myList = Array.isArray(userTags[deviceId]) ? [...userTags[deviceId]] : [];
    const alreadyHas = myList.includes(tag);

    if (on && !alreadyHas) {
      myList.push(tag);
      userTags[deviceId] = myList;
      tags[tag] = (Number(tags[tag]) || 0) + 1;
    } else if (!on && alreadyHas) {
      userTags[deviceId] = myList.filter(t => t !== tag);
      const nextCnt = Math.max(0, (Number(tags[tag]) || 1) - 1);
      if (nextCnt === 0) delete tags[tag];
      else tags[tag] = nextCnt;
    } else if (on && alreadyHas && !tags[tag]) {
      tags[tag] = 1;
    }

    await dbQuery(`
      INSERT INTO clients (phone, tags, user_tags, reviews, updated_at)
      VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, NOW())
      ON CONFLICT (phone) DO UPDATE SET
        tags = EXCLUDED.tags,
        user_tags = EXCLUDED.user_tags,
        updated_at = NOW()
    `, [phone, JSON.stringify(tags), JSON.stringify(userTags), JSON.stringify(reviews)]);

    if (on && deviceId && deviceId !== 'unknown') {
      await recordContestClient(deviceId, phone);
    }

    const summary = await getClientSummaryFromDb(phone, deviceId);
    res.json(summary);
  } catch (err) {
    console.error('[CLIENTS TAG ERROR]', err.message);
    res.status(500).json({ ok: false, message: err.message });
  }
});

// 6. Recenzie Client (Salvare directă în Neon PostgreSQL)
app.post('/api/clients/review', async (req, res) => {
  try {
    const rawPhone = (req.body.phone || '').trim();
    const text = (req.body.text || '').trim();
    const deviceId = (req.body.device_id || 'unknown').trim();
    const phone = normalizeMoldovaPhone(rawPhone);

    if (!phone || !text) return res.json({ ok: false, message: 'Date incomplete' });

    const existingRes = await dbQuery('SELECT * FROM clients WHERE phone = $1', [phone]);
    const row = existingRes.rows.length > 0
      ? existingRes.rows[0]
      : { tags: {}, user_tags: {}, reviews: [] };

    const tags = (row.tags && typeof row.tags === 'object') ? row.tags : {};
    const userTags = (row.user_tags && typeof row.user_tags === 'object') ? row.user_tags : {};
    const reviews = Array.isArray(row.reviews) ? [...row.reviews] : [];

    reviews.unshift({
      text,
      ts: new Date().toISOString(),
      device_id: deviceId,
      admin: false
    });

    await dbQuery(`
      INSERT INTO clients (phone, tags, user_tags, reviews, updated_at)
      VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, NOW())
      ON CONFLICT (phone) DO UPDATE SET
        reviews = EXCLUDED.reviews,
        updated_at = NOW()
    `, [phone, JSON.stringify(tags), JSON.stringify(userTags), JSON.stringify(reviews)]);

    if (deviceId && deviceId !== 'unknown') {
      await recordContestClient(deviceId, phone);
    }

    const summary = await getClientSummaryFromDb(phone, deviceId);
    res.json(summary);
  } catch (err) {
    console.error('[CLIENTS REVIEW ERROR]', err.message);
    res.status(500).json({ ok: false, message: err.message });
  }
});

// ============================================================================
// SERVICII COMUNITATE: AEROPORT CHIȘINĂU LIVE, EVENIMENTE & CONCURS
// ============================================================================

let airportFlightsCache = { flights: null, ts: 0 };
let eventsCache = { events: null, ts: 0 };

// 7.1. Aeroport Chișinău (RMO) - Tablou Sosiri Live & Coadă Taxi SHS
app.post('/api/airport/status', async (req, res) => {
  try {
    const now = Date.now();
    let flights = airportFlightsCache.flights;

    if (!flights || (now - airportFlightsCache.ts > 180000)) {
      const fresh = await fetchChisinauAirportFlights();
      if (fresh && fresh.length > 0) {
        flights = fresh;
        airportFlightsCache = { flights: fresh, ts: now };
      }
    }

    const queueCount = await countActiveAirportDrivers();
    const taxiQueue = getTaxiQueueSummary();

    res.json({
      ok: true,
      queue: queueCount,
      taxi_queue: taxiQueue,
      flights: flights || []
    });
  } catch (err) {
    console.error('[AIRPORT STATUS ERROR]', err.message);
    res.json({
      ok: true,
      queue: 0,
      taxi_queue: getTaxiQueueSummary(),
      flights: airportFlightsCache.flights || []
    });
  }
});

app.post('/api/airport/queue', (req, res) => {
  try {
    const deviceId = (req.body && req.body.device_id ? String(req.body.device_id) : 'driver').trim();
    if (deviceId) airportPings.set(deviceId, Date.now());
    recordTaxiQueuePayload(deviceId, req.body);
  } catch (e) {}
  res.json({ ok: true });
});

app.post('/api/airport/ping', (req, res) => {
  try {
    const deviceId = (req.body && req.body.device_id ? String(req.body.device_id) : '').trim();
    if (deviceId) airportPings.set(deviceId, Date.now());
  } catch (e) {}
  res.json({ ok: true });
});

// 7.2. Evenimente & Concerte Chișinău Live (Fest.md + iTicket.md + Neon DB)
app.post('/api/events/list', async (req, res) => {
  try {
    const now = Date.now();
    let events = eventsCache.events;

    if (!events || (now - eventsCache.ts > 900000)) {
      const fresh = await fetchChisinauEvents();
      if (fresh && fresh.length > 0) {
        events = fresh;
        eventsCache = { events: fresh, ts: now };
      }
    }

    res.json({
      ok: true,
      events: events || []
    });
  } catch (err) {
    console.error('[EVENTS LIST ERROR]', err.message);
    res.json({ ok: true, events: eventsCache.events || [] });
  }
});

// 7.3. Clasament Concurs Șoferi SHS (Neon DB)
app.post('/api/contest', async (req, res) => {
  try {
    const deviceId = (req.body && req.body.device_id ? String(req.body.device_id) : '').trim();
    const kvRes = await dbQuery("SELECT data FROM kv WHERE name = 'contest_drivers'");
    const drivers = (kvRes.rows.length > 0 && kvRes.rows[0].data && typeof kvRes.rows[0].data === 'object')
      ? kvRes.rows[0].data
      : {};

    const ranked = Object.entries(drivers)
      .map(([devId, info]) => ({
        devId,
        count: Array.isArray(info && info.clients) ? info.clients.length : 0
      }))
      .filter(x => x.count > 0)
      .sort((a, b) => b.count - a.count);

    const top = ranked.slice(0, 10).map((item, idx) => ({
      place: idx + 1,
      name: `Șofer …${item.devId.slice(-4)}`,
      n: item.count,
      me: item.devId === deviceId
    }));

    const myIdx = ranked.findIndex(x => x.devId === deviceId);
    const myEntry = myIdx >= 0
      ? { place: myIdx + 1, count: ranked[myIdx].count }
      : { place: 0, count: 0 };

    res.json({
      ok: true,
      on: true,
      prize: '30 zile Radar + Anulare gratuit',
      count: ranked.reduce((acc, x) => acc + x.count, 0),
      top,
      my: myEntry
    });
  } catch (err) {
    console.error('[CONTEST ERROR]', err.message);
    res.json({ ok: true, on: false, top: [], count: 0, my: { place: 0, count: 0 } });
  }
});

// 7.4. Înregistrare Apel Client & Rute Auxiliare Comunitate
app.post('/api/clients/call', async (req, res) => {
  try {
    const deviceId = (req.body && req.body.device_id ? String(req.body.device_id) : '').trim();
    const rawPhone = (req.body && req.body.phone ? String(req.body.phone) : '').trim();
    if (deviceId && rawPhone) {
      await recordContestClient(deviceId, rawPhone);
    }
  } catch (e) {}
  res.json({ ok: true });
});

app.post([
  '/api/chat/*',
  '/api/places/*',
  '/api/help/*',
  '/api/reports/*',
  '/api/trips/*',
  '/api/scout/*',
  '/api/referral/*',
  '/api/traffic/*',
  '/api/offer-route',
  '/api/geocode/reverse',
  '/api/geocode/search',
  '/api/geocode/learn',
  '/api/geocode',
  '/api/geocode/miss'
], (req, res) => {
  res.json({ ok: true, found: false });
});

// 7.5. Modul Anulare (SafeCancel / Отмена)
app.post('/api/cancel/status', async (req, res) => {
  try {
    const deviceId = (req.body.device_id || '').trim();
    const dev = await getOrCreateDevice(deviceId, req.body.device_info || req.body, req);
    const isBlocked = dev && dev.status === 'blocked';

    const subRes = await dbQuery('SELECT * FROM subscriptions WHERE device_id = $1', [deviceId]);
    const sub = subRes.rows.length > 0 ? subRes.rows[0] : null;
    const now = new Date();
    const cancelUntil = sub && sub.cancel_valid_until ? new Date(sub.cancel_valid_until) : (sub && sub.valid_until ? new Date(sub.valid_until) : new Date(0));
    const cancelValid = !isBlocked && (cancelUntil > now);
    const hoursLeft = cancelValid ? Math.max(0, Math.ceil((cancelUntil.getTime() - now.getTime()) / (1000 * 60 * 60))) : 0;

    res.json({
      ok: true,
      valid: cancelValid,
      active: cancelValid,
      hours_left: hoursLeft,
      trial_available: !sub || !sub.is_trial,
      banned: isBlocked,
      expires: cancelUntil.toISOString(),
      nonce: req.body.nonce || '',
      ts: Date.now()
    });
  } catch (err) {
    res.json({ ok: true, valid: true, active: true, hours_left: 720, expires: new Date(Date.now() + 30*24*60*60*1000).toISOString(), ts: Date.now() });
  }
});

app.post('/api/cancel/trial', async (req, res) => {
  try {
    const deviceId = (req.body.device_id || '').trim();
    await getOrCreateDevice(deviceId, req.body.device_info || req.body, req);
    const now = new Date();
    const trialExpires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    await dbQuery(`
      INSERT INTO subscriptions (device_id, cancel_valid_until, valid_until, is_trial, plan_name, updated_at)
      VALUES ($1, $2, $2, TRUE, 'Trial Cancel 7 Zile', NOW())
      ON CONFLICT (device_id) DO UPDATE SET 
        cancel_valid_until = GREATEST($2, COALESCE(subscriptions.cancel_valid_until, $2)),
        updated_at = NOW()
    `, [deviceId, trialExpires]);

    res.json({
      ok: true,
      valid: true,
      active: true,
      hours_left: 168,
      trial_available: false,
      banned: false,
      expires: trialExpires.toISOString(),
      nonce: req.body.nonce || '',
      ts: Date.now()
    });
  } catch (err) {
    res.json({ ok: true, valid: true, active: true, hours_left: 168, expires: new Date(Date.now() + 7*24*60*60*1000).toISOString(), ts: Date.now() });
  }
});

app.post('/api/cancel/activate', async (req, res) => {
  res.json({
    ok: false,
    valid: false,
    message: 'Activarea se face prin administrator (@neki002 pe Telegram)'
  });
});

// 7.6. Plăți & Notificări Crash
app.post('/api/pay/claim', async (req, res) => {
  res.json({
    ok: true,
    active: true,
    hours_left: 720,
    expires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    nonce: req.body.nonce || '',
    ts: Date.now()
  });
});

app.post('/api/pay/status', (req, res) => {
  res.json({
    ok: true,
    paid: false,
    status: 'PENDING'
  });
});

const recentCrashes = [];

app.post('/api/crash', (req, res) => {
  console.log('[APP CRASH REPORT]', req.body);
  recentCrashes.unshift({ at: new Date().toISOString(), body: req.body });
  if (recentCrashes.length > 30) recentCrashes.pop();
  res.json({ ok: true });
});

app.get('/api/crashes', (req, res) => {
  res.json({ ok: true, crashes: recentCrashes });
});

// ============================================================================
// 8. Dynamic Remote Core Loader (Anti-Hack / Remote DEX & Separate Subscriptions)
// ============================================================================
const CORE_VERSION = "2.6.9.25";

// Verificare Licență Dispozitiv (Radar & Anulare Separate)
app.post(['/api/core/check', '/api/core/status'], async (req, res) => {
  try {
    const deviceId = (req.body.device_id || '').trim();
    if (!deviceId) return res.json({ ok: false, valid: false, error: 'device_id_required' });

    const dev = await getOrCreateDevice(deviceId, req.body.device_info || req.body, req);
    const isBlocked = dev && dev.status === 'blocked';

    const subRes = await dbQuery('SELECT * FROM subscriptions WHERE device_id = $1', [deviceId]);
    const sub = subRes.rows.length > 0 ? subRes.rows[0] : null;

    const now = new Date();
    const radarUntil = sub && sub.radar_valid_until ? new Date(sub.radar_valid_until) : (sub && sub.valid_until ? new Date(sub.valid_until) : new Date(0));
    const cancelUntil = sub && sub.cancel_valid_until ? new Date(sub.cancel_valid_until) : (sub && sub.valid_until ? new Date(sub.valid_until) : new Date(0));

    const radarValid = !isBlocked && (radarUntil > now);
    const cancelValid = !isBlocked && (cancelUntil > now);
    const anyValid = radarValid || cancelValid;

    res.json({
      ok: true,
      valid: anyValid,
      blocked: isBlocked,
      radar_valid: radarValid,
      radar_expires: radarUntil.toISOString(),
      radar_expires_ms: radarUntil.getTime(),
      cancel_valid: cancelValid,
      cancel_expires: cancelUntil.toISOString(),
      cancel_expires_ms: cancelUntil.getTime(),
      version: CORE_VERSION,
      message: isBlocked ? "Dispozitiv blocat de administrator!" : (anyValid ? "OK" : "Abonament expirat! Contactează @neki002 pe Telegram.")
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Descărcare Nucleu Protejat (DEX Remote Decriptat doar în RAM)
app.post(['/api/core/download', '/api/core/payload'], async (req, res) => {
  try {
    const deviceId = (req.body.device_id || '').trim();
    if (!deviceId) return res.status(400).json({ ok: false, error: 'device_id_required' });

    const dev = await getOrCreateDevice(deviceId, req.body.device_info || req.body, req);
    if (dev && dev.status === 'blocked') {
      return res.status(403).json({ ok: false, error: 'blocked', message: 'Dispozitiv blocat!' });
    }

    const subRes = await dbQuery('SELECT * FROM subscriptions WHERE device_id = $1', [deviceId]);
    const sub = subRes.rows.length > 0 ? subRes.rows[0] : null;
    const now = new Date();
    const radarUntil = sub && sub.radar_valid_until ? new Date(sub.radar_valid_until) : (sub && sub.valid_until ? new Date(sub.valid_until) : new Date(0));
    const cancelUntil = sub && sub.cancel_valid_until ? new Date(sub.cancel_valid_until) : (sub && sub.valid_until ? new Date(sub.valid_until) : new Date(0));

    const radarValid = radarUntil > now;
    const cancelValid = cancelUntil > now;
    const anyValid = radarValid || cancelValid;

    if (!anyValid) {
      return res.status(403).json({ ok: false, error: 'subscription_expired', message: 'Abonamentul tău a expirat! Contactează @neki002 pe Telegram.' });
    }

    const corePath = path.join(__dirname, 'payload', 'core.enc');
    if (!fs.existsSync(corePath)) {
      return res.status(404).json({ ok: false, error: 'payload_not_found' });
    }

    const maxExpiresMs = Math.max(radarUntil.getTime(), cancelUntil.getTime());

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Core-Version', CORE_VERSION);
    res.setHeader('X-Expires-Ms', maxExpiresMs.toString());
    res.setHeader('X-Radar-Expires-Ms', radarUntil.getTime().toString());
    res.setHeader('X-Cancel-Expires-Ms', cancelUntil.getTime().toString());
    res.setHeader('X-Radar-Valid', radarValid ? '1' : '0');
    res.setHeader('X-Cancel-Valid', cancelValid ? '1' : '0');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

    fs.createReadStream(corePath).pipe(res);
  } catch (err) {
    console.error("Core download error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Descărcare APK Final
app.get('/', (req, res) => res.redirect('/admin'));

app.get('/download/SHS_Final.apk', (req, res) => {
  const payloadApk = path.join(__dirname, 'payload', 'SHS_Final.apk');
  const localApk = path.join(__dirname, '..', '..', 'Apk', 'Modded Apk', 'SHS', 'SHS_Final.apk');
  const apkPath = fs.existsSync(payloadApk) ? payloadApk : localApk;
  if (fs.existsSync(apkPath)) {
    res.download(apkPath, 'SHS_Final.apk');
  } else {
    res.status(404).send('APK-ul se compilează...');
  }
});

// ============================================================================
// 9. PANOU DE ADMINISTRARE & HARTĂ GPS LIVE
// ============================================================================
function requireAdmin(req, res, next) {
  const cookies = req.headers.cookie || '';
  if (cookies.includes('shs_auth=1')) return next();
  res.redirect('/admin/login');
}

app.get('/admin/login', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="ro">
    <head>
      <meta charset="utf-8">
      <title>Autentificare Panou SHS</title>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <script src="https://cdn.tailwindcss.com"></script>
    </head>
    <body class="bg-slate-950 text-slate-100 flex items-center justify-center min-h-screen p-4">
      <div class="max-w-md w-full bg-slate-900 border border-slate-800 rounded-3xl p-8 shadow-2xl space-y-6">
        <div class="text-center space-y-2">
          <div class="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-emerald-500/10 text-3xl border border-emerald-500/20">🚖</div>
          <h1 class="text-2xl font-bold text-white tracking-wide">SHS Admin Hub</h1>
          <p class="text-xs text-slate-400">Control Abonamente & Monitorizare GPS Live</p>
        </div>
        <form method="POST" action="/admin/login" class="space-y-4">
          <div>
            <label class="block text-xs font-semibold text-slate-300 mb-1.5">Parolă de Acces</label>
            <input type="password" name="password" required autofocus placeholder="Introdu parola..." class="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-emerald-500 focus:outline-none text-white text-sm">
          </div>
          <button type="submit" class="w-full py-3 bg-emerald-500 hover:bg-emerald-600 font-semibold rounded-xl transition shadow-lg shadow-emerald-500/20 text-white text-sm">Autentificare</button>
        </form>
      </div>
    </body>
    </html>
  `);
});

app.post('/admin/login', async (req, res) => {
  const pwd = (req.body.password || '').trim();
  const cfg = await getAppConfig();
  const realPwd = cfg.admin_password || 'shs2026';

  if (pwd === realPwd) {
    res.setHeader('Set-Cookie', 'shs_auth=1; Path=/; HttpOnly; Max-Age=864000');
    return res.redirect('/admin');
  }
  res.send('<script>alert("Parolă incorectă!"); window.location.href="/admin/login";</script>');
});

app.get('/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'shs_auth=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  res.redirect('/admin/login');
});

// 10. Actualizare Locație GPS & Stare Servicii Live
app.post('/api/device/location', async (req, res) => {
  try {
    const { device_id, lat, lng, speed, radar_active, cancel_active } = req.body;
    if (!device_id) return res.status(400).json({ ok: false, error: 'device_id_required' });

    await getOrCreateDevice(device_id, null, req);

    await dbQuery(`
      UPDATE devices SET 
        lat = COALESCE($2, lat), 
        lng = COALESCE($3, lng), 
        speed = COALESCE($4, speed), 
        radar_active = $5, 
        cancel_active = $6, 
        location_updated_at = NOW(),
        last_seen = NOW()
      WHERE device_id = $1
    `, [device_id, lat !== undefined ? lat : null, lng !== undefined ? lng : null, speed !== undefined ? speed : null, !!radar_active, !!cancel_active]);

    res.json({ ok: true });
  } catch (err) {
    console.error("Location error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 10.1. Notificare Dispozitiv Offline (Serviciu Oprit / Ieșire Aplicație)
app.post(['/api/device-offline', '/api/device/offline'], async (req, res) => {
  try {
    const deviceId = (req.body.device_id || '').trim();
    if (deviceId) {
      await dbQuery(`
        UPDATE devices SET 
          radar_active = false, 
          cancel_active = false, 
          location_updated_at = NOW(), 
          last_seen = NOW() 
        WHERE device_id = $1
      `, [deviceId]);
    }
    res.json({ ok: true, status: 'offline' });
  } catch (err) {
    console.error('[DEVICE OFFLINE ERROR]', err);
    res.json({ ok: true });
  }
});

// 10.2. Notificare Dezinstalare Dispozitiv (Uninstall / Reset)
app.post(['/api/device-uninstalled', '/api/device/uninstalled'], async (req, res) => {
  try {
    const deviceId = (req.body.device_id || '').trim();
    if (deviceId) {
      await dbQuery(`
        UPDATE devices SET 
          status = 'uninstalled', 
          radar_active = false, 
          cancel_active = false, 
          location_updated_at = NOW(), 
          last_seen = NOW() 
        WHERE device_id = $1
      `, [deviceId]);
    }
    res.json({ ok: true, status: 'uninstalled' });
  } catch (err) {
    console.error('[DEVICE UNINSTALLED ERROR]', err);
    res.json({ ok: true });
  }
});

// 10.3. Deblocare / Recuperare Dispozitiv (Unlock Recovery)
app.post(['/api/device/unlock-recovery', '/api/device/recovery'], async (req, res) => {
  try {
    const deviceId = (req.body.device_id || '').trim();
    if (!deviceId) return res.status(400).json({ ok: false, message: 'Lipsește device_id' });

    // Verificăm în baza de date dacă administratorul a deblocat dispozitivul din panoul /admin
    const devRes = await dbQuery('SELECT status FROM devices WHERE device_id = $1', [deviceId]);
    if (devRes.rows.length > 0 && devRes.rows[0].status === 'active') {
      return res.json({ ok: true, message: 'Dispozitiv deblocat cu succes de administrator!' });
    }

    res.status(403).json({ ok: false, message: 'Dispozitivul este blocat! Deblocarea se poate face numai de către administrator din panoul de control.' });
  } catch (err) {
    console.error('[UNLOCK RECOVERY ERROR]', err);
    res.status(500).json({ ok: false, message: err.message });
  }
});

// 11. Endpoint Live pentru Hartă (JSON)
app.get('/api/admin/devices-locations', requireAdmin, async (req, res) => {
  try {
    const result = await dbQuery(`
      SELECT d.device_id, d.model, d.app_version, d.status, d.last_seen,
             d.lat, d.lng, d.speed, d.radar_active, d.cancel_active, d.location_updated_at,
             s.radar_valid_until, s.cancel_valid_until, s.is_trial
      FROM devices d
      LEFT JOIN subscriptions s ON d.device_id = s.device_id
      ORDER BY d.last_seen DESC
    `);
    const cleanDevices = result.rows.map(d => ({ ...d, model: resolveDeviceModel(d.model) }));
    res.json({ ok: true, devices: cleanDevices });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});


// ============================================================================
// 12. Formatare Dată & Timp Rămas (Standard 24h Strict, Fără AM/PM sau texte confuze)
// ============================================================================

function formatRemaining(targetDate, now) {
  if (!targetDate) return { text: 'EXPIRAT', active: false, class: 'bg-rose-500/10 text-rose-400 border-rose-500/20' };
  const d = new Date(targetDate);
  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0) return { text: 'EXPIRAT', active: false, class: 'bg-rose-500/10 text-rose-400 border-rose-500/20' };

  const totalMin = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;

  let text = '';
  if (days > 0) text += `${days}z `;
  if (hours > 0 || days > 0) text += `${hours}h `;
  text += `${mins}m`;

  return { text: `${text} rămase`, active: true, class: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' };
}

function formatLocal24h(d) {
  if (!d) return 'Nesetat (Expirat)';
  const dt = new Date(d);
  if (isNaN(dt.getTime()) || dt.getTime() <= 0) return 'Nesetat (Expirat)';
  return dt.toLocaleString('ro-RO', {
    timeZone: 'Europe/Chisinau',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

// ============================================================================
// 13. Panoul Principal de Administrare (/admin)
// ============================================================================

app.get('/admin', requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');

  const devsRes = await dbQuery(`
    SELECT d.device_id, d.model, d.app_version, d.ip, d.status, d.last_seen,
           d.lat, d.lng, d.speed, d.radar_active, d.cancel_active, d.location_updated_at,
           s.radar_valid_until, s.cancel_valid_until, s.is_trial
    FROM devices d
    LEFT JOIN subscriptions s ON d.device_id = s.device_id
    ORDER BY d.last_seen DESC
  `);

  const now = new Date();

  // Statistici Live
  let radarCount = 0;
  let cancelCount = 0;
  let bothCount = 0;
  let totalDrivers = devsRes.rows.length;

  devsRes.rows.forEach(d => {
    if (d.radar_active && d.cancel_active) bothCount++;
    else if (d.radar_active) radarCount++;
    else if (d.cancel_active) cancelCount++;
  });

  const cardsHtml = devsRes.rows.map(d => {
    const isBlocked = d.status === 'blocked';
    const radarInfo = formatRemaining(d.radar_valid_until, now);
    const cancelInfo = formatRemaining(d.cancel_valid_until, now);

    const radarDateFormatted = formatLocal24h(d.radar_valid_until);
    const cancelDateFormatted = formatLocal24h(d.cancel_valid_until);

    // Default picker date (mâine)
    const tomorrow = new Date(now.getTime() + 24 * 3600 * 1000);
    const defDateStr = tomorrow.toISOString().split('T')[0];

    const hasGps = d.lat && d.lng;
    let gpsBadge = '<span class="px-2.5 py-1 rounded-md text-xs bg-slate-800 text-slate-400 border border-slate-700">⚪ GPS Inactiv</span>';
    if (d.radar_active && d.cancel_active) {
      gpsBadge = `<span class="px-2.5 py-1 rounded-md text-xs bg-amber-500/10 text-amber-400 border border-amber-500/20 font-medium animate-pulse">🟡 Radar + Anulare (${Math.round(d.speed || 0)} km/h)</span>`;
    } else if (d.radar_active) {
      gpsBadge = `<span class="px-2.5 py-1 rounded-md text-xs bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-medium animate-pulse">🟢 Radar Pornit (${Math.round(d.speed || 0)} km/h)</span>`;
    } else if (d.cancel_active) {
      gpsBadge = `<span class="px-2.5 py-1 rounded-md text-xs bg-sky-500/10 text-sky-400 border border-sky-500/20 font-medium animate-pulse">🔵 Anulare Pornită (${Math.round(d.speed || 0)} km/h)</span>`;
    }

    const flyBtn = hasGps 
      ? `<button onclick="flyToDevice('${d.device_id}')" class="px-2.5 py-1 text-xs rounded-md bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 border border-indigo-500/20 font-medium transition flex items-center gap-1">📍 Pe Hartă</button>`
      : '';

    const displayModel = resolveDeviceModel(d.model);

    return `
      <div class="bg-slate-900/90 border border-slate-800 hover:border-slate-700/80 rounded-2xl p-5 shadow-xl transition space-y-4 dev-card" data-search="${(d.device_id + ' ' + displayModel).toLowerCase()}">
        
        <!-- Antet Dispozitiv -->
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-slate-800 flex items-center justify-center text-lg font-bold text-slate-300">
              ${isBlocked ? '🚫' : '🚖'}
            </div>
            <div>
              <div class="flex items-center gap-2">
                <span class="font-bold text-white text-base">${displayModel}</span>
                ${isBlocked 
                  ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-400 border border-rose-500/30">BLOCAT</span>' 
                  : '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">ACTIV</span>'}
              </div>
              <div class="text-xs text-slate-400 font-mono mt-0.5">ID: ${d.device_id}</div>
            </div>
          </div>

          <div class="flex items-center gap-2">
            ${gpsBadge}
            ${flyBtn}
            <div class="text-right text-[11px] text-slate-500 pl-2">
              <div>Văzut: <span class="text-slate-300 font-mono">${formatLocal24h(d.last_seen)}</span></div>
              ${d.ip ? `<div class="text-slate-500 text-[10px]">IP: ${d.ip}</div>` : ''}
            </div>
          </div>
        </div>

        <!-- Module Separate: Radar & Anulare -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          
          <!-- MODUL 1: RADAR -->
          <div class="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3.5 space-y-3">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold text-emerald-400 flex items-center gap-1.5 uppercase tracking-wider">
                📡 Modul Radar
              </span>
              <span class="px-2 py-0.5 rounded text-[11px] font-bold border ${radarInfo.class}">
                ${radarInfo.text}
              </span>
            </div>
            
            <div class="text-xs text-slate-300">
              Expiră: <span class="font-semibold text-white font-mono">${radarDateFormatted}</span>
            </div>

            <!-- Butoane Rapide Radar -->
            <div class="flex flex-wrap items-center gap-1.5 pt-1">
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="radar">
                <input type="hidden" name="action" value="+1h">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition">+1h</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="radar">
                <input type="hidden" name="action" value="+12h">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition">+12h</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="radar">
                <input type="hidden" name="action" value="+1d">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-emerald-400 border border-slate-700 font-semibold transition">+1 Zi</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="radar">
                <input type="hidden" name="action" value="+7d">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-emerald-400 border border-slate-700 font-semibold transition">+7 Zile</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="radar">
                <input type="hidden" name="action" value="+30d">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-emerald-600/30 hover:bg-emerald-600/50 text-emerald-300 border border-emerald-500/40 font-bold transition">+30 Zile</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="radar">
                <input type="hidden" name="action" value="stop">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-400 border border-rose-500/30 font-semibold transition">⛔ Oprește</button>
              </form>
            </div>

            <!-- Selector Manual 24h Radar -->
            <form method="POST" action="/admin/sub-custom" class="flex items-center gap-1.5 pt-2 border-t border-slate-900">
              <input type="hidden" name="device_id" value="${d.device_id}">
              <input type="hidden" name="type" value="radar">
              <input type="date" name="expire_date" value="${defDateStr}" required class="px-2 py-1 text-xs rounded bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500">
              <input type="time" name="expire_time" value="18:00" required class="px-2 py-1 text-xs rounded bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500">
              <button type="submit" class="px-2.5 py-1 text-xs rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium transition">Setează</button>
            </form>
          </div>

          <!-- MODUL 2: ANULARE -->
          <div class="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3.5 space-y-3">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold text-sky-400 flex items-center gap-1.5 uppercase tracking-wider">
                ⚡ Modul Anulare
              </span>
              <span class="px-2 py-0.5 rounded text-[11px] font-bold border ${cancelInfo.class}">
                ${cancelInfo.text}
              </span>
            </div>
            
            <div class="text-xs text-slate-300">
              Expiră: <span class="font-semibold text-white font-mono">${cancelDateFormatted}</span>
            </div>

            <!-- Butoane Rapide Anulare -->
            <div class="flex flex-wrap items-center gap-1.5 pt-1">
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="cancel">
                <input type="hidden" name="action" value="+1h">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition">+1h</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="cancel">
                <input type="hidden" name="action" value="+12h">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition">+12h</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="cancel">
                <input type="hidden" name="action" value="+1d">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-sky-400 border border-slate-700 font-semibold transition">+1 Zi</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="cancel">
                <input type="hidden" name="action" value="+7d">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 text-sky-400 border border-slate-700 font-semibold transition">+7 Zile</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="cancel">
                <input type="hidden" name="action" value="+30d">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-sky-600/30 hover:bg-sky-600/50 text-sky-300 border border-sky-500/40 font-bold transition">+30 Zile</button>
              </form>
              <form method="POST" action="/admin/sub-quick" class="inline">
                <input type="hidden" name="device_id" value="${d.device_id}">
                <input type="hidden" name="type" value="cancel">
                <input type="hidden" name="action" value="stop">
                <button type="submit" class="px-2 py-1 text-xs rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-400 border border-rose-500/30 font-semibold transition">⛔ Oprește</button>
              </form>
            </div>

            <!-- Selector Manual 24h Anulare -->
            <form method="POST" action="/admin/sub-custom" class="flex items-center gap-1.5 pt-2 border-t border-slate-900">
              <input type="hidden" name="device_id" value="${d.device_id}">
              <input type="hidden" name="type" value="cancel">
              <input type="date" name="expire_date" value="${defDateStr}" required class="px-2 py-1 text-xs rounded bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-sky-500">
              <input type="time" name="expire_time" value="18:00" required class="px-2 py-1 text-xs rounded bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-sky-500">
              <button type="submit" class="px-2.5 py-1 text-xs rounded bg-sky-600 hover:bg-sky-500 text-white font-medium transition">Setează</button>
            </form>
          </div>

        </div>

        <!-- Footer Card: Acțiuni de Sistem -->
        <div class="flex items-center justify-between pt-2 border-t border-slate-800/80 text-xs text-slate-500">
          <div class="text-[11px]">
            Creat: ${d.created_at ? new Date(d.created_at).toLocaleDateString('ro-RO') : 'N/A'}
          </div>
          <div class="flex items-center gap-2">
            <form method="POST" action="/admin/toggle-block" class="inline">
              <input type="hidden" name="device_id" value="${d.device_id}">
              <button type="submit" class="px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 ${isBlocked ? 'text-emerald-400 border border-emerald-500/30' : 'text-amber-400 border border-amber-500/30'} font-medium transition">
                ${isBlocked ? '🔓 Deblochează' : '🔒 Blochează'}
              </button>
            </form>
            <form method="POST" action="/admin/delete-device" onsubmit="return confirm('Sigur doriți să ștergeți definitiv dispozitivul ${d.device_id}?');" class="inline">
              <input type="hidden" name="device_id" value="${d.device_id}">
              <button type="submit" class="px-3 py-1 rounded bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/20 font-medium transition">
                🗑️ Șterge
              </button>
            </form>
          </div>
        </div>

      </div>
    `;
  }).join('');

  res.send(`
    <!DOCTYPE html>
    <html lang="ro">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>SHS Radar · Live GPS & Control Hub</title>
      <script src="https://cdn.tailwindcss.com"></script>
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="" />
      <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin=""></script>
      <style>
        .leaflet-container { background: #1f242d; font-family: inherit; }
        .leaflet-marker-icon, .custom-leaflet-icon, .leaflet-div-icon {
          background: transparent !important;
          border: none !important;
        }
        .pin-wrapper {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 38px;
          height: 38px;
          border-radius: 9999px;
          border: 2px solid #ffffff;
          box-shadow: 0 4px 15px rgba(0,0,0,0.7);
          cursor: pointer;
          transition: transform 0.2s ease;
        }
        .pin-wrapper:hover { transform: scale(1.25); }
        .pulse-green { animation: pGreen 1.6s infinite; }
        .pulse-sky { animation: pSky 1.6s infinite; }
        .pulse-amber { animation: pAmber 1.6s infinite; }
        @keyframes pGreen { 0% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.9); } 70% { box-shadow: 0 0 0 16px rgba(16, 185, 129, 0); } 100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0); } }
        @keyframes pSky { 0% { box-shadow: 0 0 0 0 rgba(14, 165, 233, 0.9); } 70% { box-shadow: 0 0 0 16px rgba(14, 165, 233, 0); } 100% { box-shadow: 0 0 0 0 rgba(14, 165, 233, 0); } }
        @keyframes pAmber { 0% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.9); } 70% { box-shadow: 0 0 0 16px rgba(245, 158, 11, 0); } 100% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0); } }
      </style>
    </head>
    <body class="bg-slate-950 text-slate-100 min-h-screen">
      
      <!-- Antet Navigație -->
      <header class="border-b border-slate-800 bg-slate-900/90 backdrop-blur sticky top-0 z-50">
        <div class="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center font-bold text-xl border border-emerald-500/20">
              🚖
            </div>
            <div>
              <h1 class="text-base font-extrabold text-white tracking-wide">SHS Control Hub</h1>
              <p class="text-[11px] text-slate-400">Control Abonamente & Live GPS</p>
            </div>
          </div>

          <div class="flex items-center gap-4">
            <div class="hidden sm:flex items-center gap-2 text-xs">
              <span class="inline-block w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
              <span class="text-slate-300 font-mono">Live Sync</span>
            </div>
            <a href="/admin/logout" class="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/20 transition">
              Ieșire
            </a>
          </div>
        </div>
      </header>

      <main class="max-w-7xl mx-auto px-4 py-6 space-y-6">

        <!-- Bară Statistici Live -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="text-xs text-slate-400 font-medium">Radar Pornit</div>
            <div class="text-2xl font-black text-emerald-400 mt-1">${radarCount}</div>
            <div class="text-[10px] text-slate-500">Șoferi cu radar activ</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="text-xs text-slate-400 font-medium">Anulare Pornită</div>
            <div class="text-2xl font-black text-sky-400 mt-1">${cancelCount}</div>
            <div class="text-[10px] text-slate-500">Șoferi cu anulare activă</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="text-xs text-slate-400 font-medium">Radar + Anulare</div>
            <div class="text-2xl font-black text-amber-400 mt-1">${bothCount}</div>
            <div class="text-[10px] text-slate-500">Ambele module active</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="text-xs text-slate-400 font-medium">Total Înregistrate</div>
            <div class="text-2xl font-black text-white mt-1">${totalDrivers}</div>
            <div class="text-[10px] text-slate-500">Dispozitive în sistem</div>
          </div>
        </div>

        <!-- SECȚIUNEA 1: HARTA LIVE GPS -->
        <div class="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="text-lg font-bold text-white flex items-center gap-2">
                📍 Harta Live a Șoferilor în Timp Real
              </h2>
              <p class="text-xs text-slate-400">Coordonate reale transmise automat când Radarul sau Anularea este pornită</p>
            </div>
            <div class="flex items-center gap-2">
              <button onclick="centerChisinau()" class="px-3 py-1.5 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition">
                🇲🇩 Chișinău
              </button>
              <button onclick="updateMap(true)" class="px-3.5 py-1.5 text-xs font-semibold rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 transition flex items-center gap-1.5">
                🔄 Reîmprospătează
              </button>
            </div>
          </div>

          <!-- Container Hartă -->
          <div class="relative">
            <div id="map" class="h-[480px] w-full rounded-2xl overflow-hidden border border-slate-800 shadow-inner z-0"></div>
            
            <div id="mapEmptyOverlay" class="hidden absolute inset-0 bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center text-center p-6 rounded-2xl z-10 pointer-events-none">
              <div class="text-4xl mb-2">📡</div>
              <h3 class="text-base font-bold text-white">Niciun șofer activ cu GPS în acest moment</h3>
              <p class="text-xs text-slate-400 max-w-sm mt-1">Poziția pe hartă apare automat imediat ce un șofer pornește Radarul sau Anularea în aplicație.</p>
            </div>
          </div>

          <!-- Legendă Hartă -->
          <div class="flex flex-wrap items-center gap-4 text-xs text-slate-400 pt-1">
            <div class="flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-full bg-emerald-500 inline-block shadow-sm"></span>
              <span>Verde = Radar Activ</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-full bg-sky-500 inline-block shadow-sm"></span>
              <span>Albastru = Anulare Activă</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-full bg-amber-500 inline-block shadow-sm"></span>
              <span>Galben = Ambele Active</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-full bg-slate-600 inline-block"></span>
              <span>Gri = Inactiv</span>
            </div>
          </div>
        </div>

        <!-- SECȚIUNEA 2: CONTROL ABONAMENTE & DISPOZITIVE -->
        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="text-lg font-bold text-white flex items-center gap-2">
                📱 Control Dispozitive & Abonamente Separate
              </h2>
              <p class="text-xs text-slate-400">Prelungire rapidă sau setare dată/oră 24h independent pentru Radar și Anulare</p>
            </div>

            <!-- Căutare Rapidă -->
            <div class="w-full sm:w-72">
              <input type="text" id="devSearch" onkeyup="filterDevices()" placeholder="🔍 Caută model sau ID dispozitiv..." class="w-full px-4 py-2 text-xs rounded-xl bg-slate-900 border border-slate-800 focus:border-emerald-500 focus:outline-none text-white">
            </div>
          </div>

          <!-- Lista Cardurilor de Dispozitive -->
          <div id="devicesContainer" class="space-y-4">
            ${cardsHtml || '<div class="p-8 text-center bg-slate-900 border border-slate-800 rounded-2xl text-slate-400 text-sm">Nu există dispozitive înregistrate încă.</div>'}
          </div>
        </div>

      </main>

      <!-- SCRIPTURI ȘI HARTĂ LEAFLET -->
      <script>
        const map = L.map('map', {
          zoomControl: true,
          attributionControl: false
        }).setView([47.0245, 28.8322], 12);
        
        // Harta Dark Profesională (Esri Dark Canvas - Fără Watermark, Fără API Key, 100% Gratuit)
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
          maxNativeZoom: 16,
          maxZoom: 19
        }).addTo(map);

        // Denumiri Străzi & Orașe în format Dark
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
          maxNativeZoom: 16,
          maxZoom: 19
        }).addTo(map);

        const markers = {};

        function centerChisinau() {
          map.setView([47.0245, 28.8322], 12);
        }

        function createCarPin(color, pulseClass) {
          return '<div class="pin-wrapper ' + pulseClass + '" style="background:' + color + ';">' +
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/>' +
            '<circle cx="7" cy="17" r="2"/>' +
            '<circle cx="17" cy="17" r="2"/>' +
            '</svg>' +
            '</div>';
        }

        async function updateMap(manual) {
          try {
            const res = await fetch('/api/admin/devices-locations');
            const data = await res.json();
            if (!data.ok || !data.devices) return;

            const bounds = [];
            let activeGpsCount = 0;

            data.devices.forEach(d => {
              if (!d.lat || !d.lng) return;

              activeGpsCount++;
              let pinColor = '#10b981';
              let pulseClass = 'pulse-green';
              let statusLabel = '🟢 Radar Pornit';

              if (d.radar_active && d.cancel_active) {
                pinColor = '#f59e0b';
                pulseClass = 'pulse-amber';
                statusLabel = '🟡 Radar + Anulare Active';
              } else if (d.cancel_active) {
                pinColor = '#0ea5e9';
                pulseClass = 'pulse-sky';
                statusLabel = '🔵 Anulare Activă';
              } else if (!d.radar_active && !d.cancel_active) {
                pinColor = '#475569';
                pulseClass = '';
                statusLabel = '⚪ Inactiv pe Traseu';
              }

              const customIcon = L.divIcon({
                className: 'custom-leaflet-icon',
                html: createCarPin(pinColor, pulseClass),
                iconSize: [38, 38],
                iconAnchor: [19, 19]
              });

              const speedVal = d.speed ? Math.round(d.speed) : 0;
              const popupHtml = '<div class="text-slate-900 p-2.5 space-y-1.5 font-sans min-w-[200px]">' +
                '<div class="font-bold text-sm text-slate-900">' + (d.model || 'Model Necunoscut') + '</div>' +
                '<div class="text-xs font-bold" style="color:' + pinColor + '">' + statusLabel + '</div>' +
                '<div class="text-xs">⚡ Viteză: <b>' + speedVal + ' km/h</b></div>' +
                '<div class="text-[11px] text-slate-600 font-mono">ID: ' + d.device_id + '</div>' +
                '<div class="text-[10px] text-slate-500">Actualizat: ' + new Date(d.location_updated_at || d.last_seen).toLocaleTimeString('ro-RO') + '</div>' +
                '</div>';

              if (markers[d.device_id]) {
                markers[d.device_id].setLatLng([d.lat, d.lng]);
                markers[d.device_id].setIcon(customIcon);
                markers[d.device_id].setPopupContent(popupHtml);
              } else {
                const marker = L.marker([d.lat, d.lng], { icon: customIcon }).addTo(map);
                marker.bindPopup(popupHtml);
                markers[d.device_id] = marker;
              }

              bounds.push([d.lat, d.lng]);
            });

            const emptyOverlay = document.getElementById('mapEmptyOverlay');
            if (activeGpsCount === 0) {
              if (emptyOverlay) emptyOverlay.classList.remove('hidden');
            } else {
              if (emptyOverlay) emptyOverlay.classList.add('hidden');
              if (manual && bounds.length > 0) {
                map.fitBounds(bounds, { padding: [50, 50], maxZoom: 15 });
              }
            }
          } catch (e) {
            console.error("Map update error:", e);
          }
        }

        function flyToDevice(devId) {
          if (markers[devId]) {
            const ll = markers[devId].getLatLng();
            map.flyTo(ll, 16);
            markers[devId].openPopup();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          } else {
            alert("Acest dispozitiv nu are încă coordonate GPS transmise de aplicație.");
          }
        }

        function filterDevices() {
          const q = document.getElementById('devSearch').value.toLowerCase();
          const cards = document.querySelectorAll('.dev-card');
          cards.forEach(c => {
            const data = c.getAttribute('data-search') || '';
            c.style.display = data.includes(q) ? '' : 'none';
          });
        }

        // Inițializare & refresh automat la fiecare 4 secunde
        updateMap(true);
        setInterval(() => updateMap(false), 4000);
      </script>
    </body>
    </html>
  `);
});

// ============================================================================
// 14. Acțiuni Gestionare Abonamente Separate (Radar / Anulare)
// ============================================================================

// Prelungire Rapidă (+1h, +12h, +1d, +7d, +30d, stop)
app.post('/admin/sub-quick', requireAdmin, async (req, res) => {
  const { device_id, type, action } = req.body;
  if (!device_id || !type) return res.redirect('/admin');

  const colName = type === 'cancel' ? 'cancel_valid_until' : 'radar_valid_until';
  const subRes = await dbQuery(`SELECT radar_valid_until, cancel_valid_until FROM subscriptions WHERE device_id = $1`, [device_id]);

  let baseDate = new Date();
  if (subRes.rows.length > 0 && subRes.rows[0][colName]) {
    const existing = new Date(subRes.rows[0][colName]);
    if (existing > baseDate) baseDate = existing;
  }

  let newDate = new Date(baseDate);

  if (action === '+1h') newDate = new Date(baseDate.getTime() + 1 * 60 * 60 * 1000);
  else if (action === '+12h') newDate = new Date(baseDate.getTime() + 12 * 60 * 60 * 1000);
  else if (action === '+1d') newDate = new Date(baseDate.getTime() + 24 * 60 * 60 * 1000);
  else if (action === '+7d') newDate = new Date(baseDate.getTime() + 7 * 24 * 60 * 60 * 1000);
  else if (action === '+30d') newDate = new Date(baseDate.getTime() + 30 * 24 * 60 * 60 * 1000);
  else if (action === 'stop') newDate = new Date(0); // Expirat definitiv (1970)

  if (type === 'radar') {
    await dbQuery(`
      INSERT INTO subscriptions (device_id, radar_valid_until, valid_until, is_trial, updated_at)
      VALUES ($1, $2, $2, FALSE, NOW())
      ON CONFLICT (device_id) DO UPDATE SET 
        radar_valid_until = $2, 
        valid_until = GREATEST($2, COALESCE(subscriptions.cancel_valid_until, $2)),
        is_trial = FALSE, 
        updated_at = NOW()
    `, [device_id, newDate]);
  } else if (type === 'cancel') {
    await dbQuery(`
      INSERT INTO subscriptions (device_id, cancel_valid_until, valid_until, is_trial, updated_at)
      VALUES ($1, $2, $2, FALSE, NOW())
      ON CONFLICT (device_id) DO UPDATE SET 
        cancel_valid_until = $2, 
        valid_until = GREATEST(COALESCE(subscriptions.radar_valid_until, $2), $2),
        is_trial = FALSE, 
        updated_at = NOW()
    `, [device_id, newDate]);
  }

  res.redirect('/admin');
});

// Setare Manuală Dată & Oră (Format Exact 24h, Europe/Chisinau)
app.post('/admin/sub-custom', requireAdmin, async (req, res) => {
  const { device_id, type, expire_date, expire_time } = req.body;
  if (device_id && type && expire_date) {
    const timeVal = expire_time || '18:00';
    const targetDate = new Date(`${expire_date}T${timeVal}:00+02:00`);

    if (type === 'radar') {
      await dbQuery(`
        INSERT INTO subscriptions (device_id, radar_valid_until, valid_until, is_trial, updated_at)
        VALUES ($1, $2, $2, FALSE, NOW())
        ON CONFLICT (device_id) DO UPDATE SET 
          radar_valid_until = $2, 
          valid_until = GREATEST($2, COALESCE(subscriptions.cancel_valid_until, $2)),
          is_trial = FALSE, 
          updated_at = NOW()
      `, [device_id, targetDate]);
    } else if (type === 'cancel') {
      await dbQuery(`
        INSERT INTO subscriptions (device_id, cancel_valid_until, valid_until, is_trial, updated_at)
        VALUES ($1, $2, $2, FALSE, NOW())
        ON CONFLICT (device_id) DO UPDATE SET 
          cancel_valid_until = $2, 
          valid_until = GREATEST(COALESCE(subscriptions.radar_valid_until, $2), $2),
          is_trial = FALSE, 
          updated_at = NOW()
      `, [device_id, targetDate]);
    }
  }
  res.redirect('/admin');
});

// Blocare / Deblocare Dispozitiv
app.post('/admin/toggle-block', requireAdmin, async (req, res) => {
  const { device_id } = req.body;
  if (device_id) {
    const devRes = await dbQuery('SELECT status FROM devices WHERE device_id = $1', [device_id]);
    if (devRes.rows.length > 0) {
      const newStatus = devRes.rows[0].status === 'blocked' ? 'active' : 'blocked';
      await dbQuery('UPDATE devices SET status = $2 WHERE device_id = $1', [device_id, newStatus]);
    }
  }
  res.redirect('/admin');
});

// Ștergere Dispozitiv Definitivă
app.post('/admin/delete-device', requireAdmin, async (req, res) => {
  const { device_id } = req.body;
  if (device_id) {
    await dbQuery('DELETE FROM devices WHERE device_id = $1', [device_id]);
  }
  res.redirect('/admin');
});

// Pornire Server
app.listen(PORT, async () => {
  console.log(`[SHS-SERVER] Pornit cu succes pe portul ${PORT}`);
  await initDb();
});

