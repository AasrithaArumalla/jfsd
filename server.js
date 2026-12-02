'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const root = __dirname;
const dataPath = path.join(root, 'data.json');
const tempDataPath = `${dataPath}.tmp`;
const staticDir = path.join(root, 'public');
const MAX_BODY_SIZE = 1024 * 1024;

const STORE = 'Club Store';
const CATEGORIES = ['Media', 'Events', 'Technical', 'Branding', 'Sports', 'Other'];
const CONDITIONS = ['Excellent', 'Good', 'Fair', 'Needs repair'];
const LIMITS = { name: 100, code: 30, location: 100, person: 80, club: 80, notes: 500 };

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

/* ---------- dates (local time, not UTC) ---------- */

function localDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/* ---------- seed data ---------- */

function makeSeed() {
  return {
    assets: [
      { id: 1, name: 'Canon EOS 200D Camera', category: 'Media', code: 'MDC-014', condition: 'Good', location: 'Media Room', holder: 'Aarav Mehta', status: 'Assigned' },
      { id: 2, name: 'JBL PartyBox Speaker', category: 'Events', code: 'EVT-008', condition: 'Excellent', location: 'Store Room A', holder: 'Unassigned', status: 'Available' },
      { id: 3, name: 'Robotics Toolkit', category: 'Technical', code: 'TEC-021', condition: 'Fair', location: 'Innovation Lab', holder: 'Kabir Shah', status: 'Assigned' },
      { id: 4, name: 'Club Banner Set', category: 'Branding', code: 'BRD-003', condition: 'Good', location: 'Store Room B', holder: 'Unassigned', status: 'Available' }
    ],
    handovers: [
      { id: 1, assetId: 1, from: 'Aarav Mehta', to: 'Diya Nair', club: 'Photography Club', dueDate: localDate(7), notes: 'Return with charged battery and SD card.', condition: 'Good', status: 'Pending approval', createdAt: localDate(-1) },
      { id: 2, assetId: 3, from: 'Ishita Rao', to: 'Kabir Shah', club: 'Robotics Club', dueDate: localDate(3), notes: 'Kit is complete except one Allen key.', condition: 'Fair', status: 'Completed', createdAt: localDate(-6) }
    ]
  };
}

/* ---------- storage ---------- */

function writeData(data) {
  fs.writeFileSync(tempDataPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempDataPath, dataPath);
}

function readData() {
  if (!fs.existsSync(dataPath)) {
    const fresh = makeSeed();
    writeData(fresh);
    return fresh;
  }

  let data;
  try {
    data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  } catch {
    throw new Error('data.json is not valid JSON. Fix or delete it to re-create sample data.');
  }

  if (!data || !Array.isArray(data.assets) || !Array.isArray(data.handovers)) {
    throw new Error('data.json has an invalid structure.');
  }
  return data;
}

/* ---------- helpers ---------- */

const lower = value => String(value ?? '').trim().toLowerCase();

function nextId(items) {
  return items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
}

function text(value, label, max, required = false) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (required && !v) throw new HttpError(400, `${label} is required.`);
  if (v.length > max) throw new HttpError(400, `${label} must be ${max} characters or fewer.`);
  return v;
}

function choice(value, label, allowed, fallback) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return fallback;
  const match = allowed.find(a => a.toLowerCase() === v.toLowerCase());
  if (!match) throw new HttpError(400, `${label} is not valid.`);
  return match;
}

const hasPending = (db, assetId, exceptId = null) =>
  db.handovers.some(h =>
    Number(h.assetId) === assetId &&
    h.status === 'Pending approval' &&
    h.id !== exceptId
  );

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;

    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        done = true;
        chunks.length = 0;
        reject(new HttpError(413, 'Request body is too large.', { Connection: 'close' }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const data = raw ? JSON.parse(raw) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
        resolve(data);
      } catch {
        reject(new HttpError(400, 'Invalid JSON in request body.'));
      }
    });

    req.on('error', error => {
      if (!done) { done = true; reject(error); }
    });
  });
}

function json(res, status, data, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  res.end(JSON.stringify(data));
}

/* ---------- business logic ---------- */

function dashboard(db) {
  const total = db.assets.length;
  const available = db.assets.filter(a => a.status === 'Available').length;
  const pending = db.handovers.filter(h => h.status === 'Pending approval').length;
  const recent = db.handovers.slice().sort((a, b) => b.id - a.id).slice(0, 5);
  return { total, available, assigned: total - available, pending, recent };
}

function createAsset(item, db) {
  const name = text(item.name, 'Asset name', LIMITS.name, true);
  const code = text(item.code, 'Asset ID', LIMITS.code, true);

  if (db.assets.some(a => lower(a.code) === lower(code))) {
    throw new HttpError(400, 'That asset ID already exists.');
  }

  const asset = {
    id: nextId(db.assets),
    name,
    category: choice(item.category, 'Category', CATEGORIES, 'Other'),
    code,
    condition: choice(item.condition, 'Condition', CONDITIONS, 'Good'),
    location: text(item.location, 'Storage location', LIMITS.location) || 'Not specified',
    holder: 'Unassigned',
    status: 'Available'
  };

  db.assets.push(asset);
  writeData(db);
  return asset;
}

function createHandover(item, db) {
  const asset = db.assets.find(a => a.id === Number(item.assetId));
  if (!asset) throw new HttpError(400, 'Choose a valid asset.');

  const to = text(item.to, 'Incoming member', LIMITS.person, true);
  const dueDate = text(item.dueDate, 'Return date', 10, true);
  const requestedFrom = text(item.from, 'Outgoing member', LIMITS.person);

  if (!isValidDate(dueDate)) throw new HttpError(400, 'Enter a valid return date.');
  if (dueDate < localDate()) throw new HttpError(400, 'Return date cannot be in the past.');

  let from;
  if (asset.status === 'Available') {
    from = STORE;
  } else {
    if (requestedFrom && lower(requestedFrom) !== lower(asset.holder)) {
      throw new HttpError(400, 'The chosen asset is not held by the stated outgoing member.');
    }
    from = asset.holder;
  }

  if (lower(from) === lower(to)) {
    throw new HttpError(400, 'Outgoing and incoming members cannot be the same.');
  }
  if (hasPending(db, asset.id)) {
    throw new HttpError(400, 'This asset already has a pending handover request.');
  }

  const handover = {
    id: nextId(db.handovers),
    assetId: asset.id,
    from,
    to,
    club: text(item.club, 'Club', LIMITS.club) || 'General',
    dueDate,
    notes: text(item.notes, 'Notes', LIMITS.notes),
    condition: choice(item.condition, 'Condition', CONDITIONS, asset.condition),
    status: 'Pending approval',
    createdAt: localDate()
  };

  db.handovers.push(handover);
  writeData(db);
  return handover;
}

function approveHandover(id, db) {
  const handover = db.handovers.find(h => h.id === id);
  if (!handover || handover.status !== 'Pending approval') {
    throw new HttpError(404, 'Pending handover not found.');
  }

  const asset = db.assets.find(a => a.id === handover.assetId);
  if (!asset) throw new HttpError(400, 'The asset linked to this handover no longer exists.');

  if (hasPending(db, handover.assetId, handover.id)) {
    throw new HttpError(409, 'Another pending handover exists for this asset.');
  }
  if (asset.status !== 'Available' && lower(asset.holder) !== lower(handover.from)) {
    throw new HttpError(409, 'The asset holder has changed. This handover cannot be approved.');
  }

  handover.status = 'Completed';
  asset.holder = handover.to;
  asset.status = 'Assigned';
  asset.condition = handover.condition;

  writeData(db);
  return handover;
}

function rejectHandover(id, db) {
  const handover = db.handovers.find(h => h.id === id);
  if (!handover || handover.status !== 'Pending approval') {
    throw new HttpError(404, 'Pending handover not found.');
  }
  handover.status = 'Rejected';
  writeData(db);
  return handover;
}

function returnAsset(id, db) {
  const asset = db.assets.find(a => a.id === id);
  if (!asset) throw new HttpError(404, 'Asset not found.');
  if (asset.status === 'Available') throw new HttpError(409, 'This asset is already in the store.');
  if (hasPending(db, asset.id)) {
    throw new HttpError(409, 'Approve or reject the pending handover for this asset first.');
  }

  const today = localDate();
  db.handovers.push({
    id: nextId(db.handovers),
    assetId: asset.id,
    from: asset.holder,
    to: STORE,
    club: 'General',
    dueDate: today,
    notes: 'Returned to store.',
    condition: asset.condition,
    status: 'Completed',
    createdAt: today
  });

  asset.holder = 'Unassigned';
  asset.status = 'Available';

  writeData(db);
  return asset;
}

/* ---------- API router ---------- */

async function handleApi(req, pathname) {
  const method = req.method;
  const allow = (...methods) => {
    if (!methods.includes(method)) {
      throw new HttpError(405, 'Method not allowed.', { Allow: methods.join(', ') });
    }
  };
  let match;

  if (pathname === '/api/dashboard') {
    allow('GET');
    return [200, dashboard(readData())];
  }

  if (pathname === '/api/assets') {
    allow('GET', 'POST');
    if (method === 'GET') return [200, readData().assets];
    const item = await readBody(req);          // parse first…
    return [201, createAsset(item, readData())]; // …then read fresh data
  }

  if (pathname === '/api/handovers') {
    allow('GET', 'POST');
    if (method === 'GET') return [200, readData().handovers];
    const item = await readBody(req);
    return [201, createHandover(item, readData())];
  }

  if ((match = pathname.match(/^\/api\/handovers\/(\d{1,15})\/(approve|reject)$/))) {
    allow('PATCH');
    const id = Number(match[1]);
    const db = readData();
    return [200, match[2] === 'approve' ? approveHandover(id, db) : rejectHandover(id, db)];
  }

  if ((match = pathname.match(/^\/api\/assets\/(\d{1,15})\/return$/))) {
    allow('PATCH');
    return [200, returnAsset(Number(match[1]), readData())];
  }

  throw new HttpError(404, 'API endpoint not found.');
}

/* ---------- static files ---------- */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function plain(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function serveFile(req, res, requestedPath) {
  if (requestedPath.includes('\0')) return plain(res, 400, 'Invalid file path');

  const file = path.resolve(staticDir, requestedPath);
  const relativePath = path.relative(staticDir, file);

  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    return plain(res, 403, 'Forbidden');
  }

  fs.stat(file, (statError, stats) => {
    if (statError || !stats.isFile()) return plain(res, 404, 'Not found');

    const headers = {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    };

    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      return res.end();
    }

    fs.readFile(file, (readError, content) => {
      if (readError) return plain(res, 500, 'Could not read file');
      res.writeHead(200, headers);
      res.end(content);
    });
  });
}

/* ---------- server ---------- */

const server = http.createServer(async (req, res) => {
  try {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      throw new HttpError(400, 'Invalid request URL.');
    }

    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      const [status, data] = await handleApi(req, pathname);
      return json(res, status, data);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return plain(res.writeHead(405, { Allow: 'GET, HEAD' }) && res, 405, 'Method not allowed');
    }

    let requestedPath;
    try {
      requestedPath = decodeURIComponent(pathname === '/' ? 'index.html' : pathname.slice(1));
    } catch {
      return plain(res, 400, 'Invalid file path');
    }

    serveFile(req, res, requestedPath);
  } catch (error) {
    const known = error instanceof HttpError;
    if (!known) console.error('Server error:', error);
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    json(
      res,
      known ? error.status : 500,
      { error: known ? error.message : 'An internal server error occurred.' },
      known ? error.headers : {}
    );
  }
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set another one with PORT=3001 npm start`);
  } else {
    console.error('Server failed to start:', error);
  }
  process.exit(1);
});

server.listen(PORT, () => {
  console.log(`ClubTrack server running at http://localhost:${PORT}`);
});
