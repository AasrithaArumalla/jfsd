
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const root = __dirname;
const dataPath = path.join(root, 'data.json');
const tempDataPath = `${dataPath}.tmp`;
const staticDir = path.join(root, 'public');
const MAX_BODY_SIZE = 1024 * 1024;

const seed = {
  assets: [
    { id: 1, name: 'Canon EOS 200D Camera', category: 'Media', code: 'MDC-014', condition: 'Good', location: 'Media Room', holder: 'Aarav Mehta', status: 'Assigned' },
    { id: 2, name: 'JBL PartyBox Speaker', category: 'Events', code: 'EVT-008', condition: 'Excellent', location: 'Store Room A', holder: 'Unassigned', status: 'Available' },
    { id: 3, name: 'Robotics Toolkit', category: 'Technical', code: 'TEC-021', condition: 'Fair', location: 'Innovation Lab', holder: 'Ishita Rao', status: 'Assigned' },
    { id: 4, name: 'Club Banner Set', category: 'Branding', code: 'BRD-003', condition: 'Good', location: 'Store Room B', holder: 'Unassigned', status: 'Available' }
  ],
  handovers: [
    { id: 1, assetId: 1, from: 'Aarav Mehta', to: 'Diya Nair', club: 'Photography Club', dueDate: '2026-09-25', notes: 'Return with charged battery and SD card.', condition: 'Good', status: 'Pending approval', createdAt: '2026-09-21' },
    { id: 2, assetId: 3, from: 'Ishita Rao', to: 'Kabir Shah', club: 'Robotics Club', dueDate: '2026-09-19', notes: 'Kit is complete except one Allen key.', condition: 'Fair', status: 'Completed', createdAt: '2026-09-15' }
  ]
};

function json(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });

  res.end(JSON.stringify(data));
}

function readData() {
  if (!fs.existsSync(dataPath)) {
    writeData(seed);
    return JSON.parse(JSON.stringify(seed));
  }

  const raw = fs.readFileSync(dataPath, 'utf8');
  const data = JSON.parse(raw);

  if (
    !data ||
    !Array.isArray(data.assets) ||
    !Array.isArray(data.handovers)
  ) {
    throw new Error('The data.json file has an invalid structure.');
  }

  return data;
}

function writeData(data) {
  const content = JSON.stringify(data, null, 2);

  fs.writeFileSync(tempDataPath, content, 'utf8');
  fs.renameSync(tempDataPath, dataPath);
}

function nextId(items) {
  return items.reduce((max, item) => {
    return Math.max(max, Number(item.id) || 0);
  }, 0) + 1;
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

function body(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    let finished = false;

    req.on('data', chunk => {
      if (finished) return;

      size += chunk.length;

      if (size > MAX_BODY_SIZE) {
        finished = true;
        reject(new Error('Request body is too large.'));
        req.destroy();
        return;
      }

      raw += chunk.toString();
    });

    req.on('end', () => {
      if (finished) return;

      try {
        const data = raw ? JSON.parse(raw) : {};

        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          return reject(new Error('Request body must be a JSON object.'));
        }

        resolve(data);
      } catch {
        reject(new Error('Invalid JSON in request body.'));
      }
    });

    req.on('error', error => {
      if (!finished) reject(error);
    });
  });
}

function serveFile(res, requestedPath) {
  const file = path.resolve(staticDir, requestedPath);
  const relativePath = path.relative(staticDir, file);

  if (
    relativePath.startsWith('..') ||
    path.isAbsolute(relativePath)
  ) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  const extension = path.extname(file).toLowerCase();

  const types = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp'
  };

  fs.stat(file, (statError, stats) => {
    if (statError || !stats.isFile()) {
      res.writeHead(404);
      return res.end('Not found');
    }

    fs.readFile(file, (readError, content) => {
      if (readError) {
        res.writeHead(500);
        return res.end('Could not read file');
      }

      res.writeHead(200, {
        'Content-Type': `${types[extension] || 'application/octet-stream'}; charset=utf-8`,
        'X-Content-Type-Options': 'nosniff'
      });

      res.end(content);
    });
  });
}

function validateAsset(item, assets) {
  const name = cleanText(item.name);
  const code = cleanText(item.code);

  if (!name || !code) {
    return 'Asset name and ID are required.';
  }

  const duplicate = assets.some(asset =>
    cleanText(asset.code).toLowerCase() === code.toLowerCase()
  );

  if (duplicate) {
    return 'That asset ID already exists.';
  }

  return null;
}

function createAsset(item, db) {
  const error = validateAsset(item, db.assets);

  if (error) {
    return { error };
  }

  const asset = {
    id: nextId(db.assets),
    name: cleanText(item.name),
    category: cleanText(item.category) || 'Other',
    code: cleanText(item.code),
    condition: cleanText(item.condition) || 'Good',
    location: cleanText(item.location) || 'Not specified',
    holder: 'Unassigned',
    status: 'Available'
  };

  db.assets.push(asset);
  writeData(db);

  return { asset };
}

function createHandover(item, db) {
  const assetId = Number(item.assetId);
  const asset = db.assets.find(a => a.id === assetId);

  const from = cleanText(item.from);
  const to = cleanText(item.to);
  const dueDate = cleanText(item.dueDate);

  if (!asset || !from || !to || !dueDate) {
    return {
      error: 'Complete all required handover fields.'
    };
  }

  if (!isValidDate(dueDate)) {
    return {
      error: 'Enter a valid return date.'
    };
  }

  if (from.toLowerCase() === to.toLowerCase()) {
    return {
      error: 'Outgoing and incoming members cannot be the same.'
    };
  }

  if (
    asset.status !== 'Available' &&
    cleanText(asset.holder).toLowerCase() !== from.toLowerCase()
  ) {
    return {
      error: 'The chosen asset is not held by the stated outgoing member.'
    };
  }

  const existingPending = db.handovers.some(h =>
    Number(h.assetId) === asset.id &&
    h.status === 'Pending approval'
  );

  if (existingPending) {
    return {
      error: 'This asset already has a pending handover request.'
    };
  }

  const handover = {
    id: nextId(db.handovers),
    assetId: asset.id,
    from,
    to,
    club: cleanText(item.club) || 'General',
    dueDate,
    notes: cleanText(item.notes),
    condition: cleanText(item.condition) || asset.condition,
    status: 'Pending approval',
    createdAt: new Date().toISOString().slice(0, 10)
  };

  db.handovers.push(handover);
  writeData(db);

  return { handover };
}

function approveHandover(id, db) {
  const handover = db.handovers.find(h => h.id === id);

  if (!handover || handover.status !== 'Pending approval') {
    return {
      statusCode: 404,
      error: 'Pending handover not found.'
    };
  }

  const asset = db.assets.find(a => a.id === handover.assetId);

  if (!asset) {
    return {
      statusCode: 400,
      error: 'The asset linked to this handover no longer exists.'
    };
  }

  const anotherPending = db.handovers.some(h =>
    h.id !== handover.id &&
    h.assetId === handover.assetId &&
    h.status === 'Pending approval'
  );

  if (anotherPending) {
    return {
      statusCode: 409,
      error: 'Another pending handover exists for this asset.'
    };
  }

  if (
    asset.status !== 'Available' &&
    cleanText(asset.holder).toLowerCase() !==
      cleanText(handover.from).toLowerCase()
  ) {
    return {
      statusCode: 409,
      error: 'The asset holder has changed. This handover cannot be approved.'
    };
  }

  handover.status = 'Completed';
  asset.holder = handover.to;
  asset.status = 'Assigned';
  asset.condition = handover.condition;

  writeData(db);

  return { handover };
}

async function handleRequest(req, res) {
  let url;

  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return json(res, 400, { error: 'Invalid request URL.' });
  }

  const pathname = url.pathname;

  if (pathname === '/api/dashboard' && req.method === 'GET') {
    const db = readData();

    const total = db.assets.length;
    const available = db.assets.filter(
      asset => asset.status === 'Available'
    ).length;

    const pending = db.handovers.filter(
      handover => handover.status === 'Pending approval'
    ).length;

    const recent = db.handovers
      .slice()
      .sort((a, b) => b.id - a.id)
      .slice(0, 5);

    return json(res, 200, {
      total,
      available,
      assigned: total - available,
      pending,
      recent
    });
  }

  if (pathname === '/api/assets' && req.method === 'GET') {
    return json(res, 200, readData().assets);
  }

  if (pathname === '/api/assets' && req.method === 'POST') {
    const db = readData();
    const item = await body(req);
    const result = createAsset(item, db);

    if (result.error) {
      return json(res, 400, { error: result.error });
    }

    return json(res, 201, result.asset);
  }

  if (pathname === '/api/handovers' && req.method === 'GET') {
    return json(res, 200, readData().handovers);
  }

  if (pathname === '/api/handovers' && req.method === 'POST') {
    const db = readData();
    const item = await body(req);
    const result = createHandover(item, db);

    if (result.error) {
      return json(res, 400, { error: result.error });
    }

    return json(res, 201, result.handover);
  }

  const approvalMatch = pathname.match(
    /^\/api\/handovers\/(\d+)\/approve$/
  );

  if (approvalMatch && req.method === 'PATCH') {
    const db = readData();
    const id = Number(approvalMatch[1]);
    const result = approveHandover(id, db);

    if (result.error) {
      return json(res, result.statusCode || 400, {
        error: result.error
      });
    }

    return json(res, 200, result.handover);
  }

  if (pathname.startsWith('/api/')) {
    return json(res, 404, {
      error: 'API endpoint not found.'
    });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end('Method not allowed');
  }

  let requestedPath;
  try {
    requestedPath = decodeURIComponent(
      pathname === '/' ? 'index.html' : pathname.slice(1)
    );
  } catch {
    res.writeHead(400);
    return res.end('Invalid file path');
  }
  serveFile(res, requestedPath);
}
const server = http.createServer(async (req, res) => {
  try {
    await handleRequest(req, res);
  } catch (error) {
    console.error('Server error:', error);
    if (!res.headersSent) {
      const statusCode = error.message === 'Request body is too large.'
        ? 413
        : error.message === 'Invalid JSON in request body.' ||
          error.message === 'Request body must be a JSON object.'
          ? 400
          : 500;
      json(res, statusCode, {
        error: statusCode === 500
          ? 'An internal server error occurred.'
          : error.message
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});
server.listen(PORT, () => {
  console.log(`ClubTrack server running at http://localhost:${PORT}`);
});
