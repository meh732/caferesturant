import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import {defineConfig, Plugin} from 'vite';

import fs from 'fs';
import {
  IRANIAN_POS_DRIVERS,
  testPosTerminalConnection,
  scanLanPosTerminals,
  sendAmountToPosTerminal
} from './pos-terminal-bridge.js';
import {
  checkServerLicenseStatus,
  activateServerLicense
} from './server-license.js';

function networkApiPlugin(): Plugin {
  // Persistent Server DB file storage in Vite dev mode
  const dataDir = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    try { fs.mkdirSync(dataDir, { recursive: true }); } catch (e) {}
  }
  const dbFilePath = path.join(dataDir, 'arka_db.json');
  let serverDbState = {
    version: 1,
    lastUpdated: Date.now(),
    data: {} as Record<string, any>
  };

  let sseClients: any[] = [];

  function broadcastDbChange(isReset = false) {
    const payload = JSON.stringify({
      type: isReset ? 'DB_RESET' : 'DB_CHANGED',
      version: serverDbState.version,
      lastUpdated: serverDbState.lastUpdated
    });
    for (let i = sseClients.length - 1; i >= 0; i--) {
      try {
        sseClients[i].write(`data: ${payload}\n\n`);
      } catch (err) {
        sseClients.splice(i, 1);
      }
    }
  }

  function ensureDefaultSeedData() {
    if (!serverDbState.data || typeof serverDbState.data !== 'object') {
      serverDbState.data = {};
    }
  }

  if (fs.existsSync(dbFilePath)) {
    try {
      const raw = fs.readFileSync(dbFilePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        serverDbState = {
          version: parsed.version || 1,
          lastUpdated: parsed.lastUpdated || Date.now(),
          data: parsed.data || {}
        };
      }
    } catch (e) {}
  }
  ensureDefaultSeedData();

  const saveDevDb = () => {
    try {
      const tempPath = `${dbFilePath}.tmp`;
      const bakPath = `${dbFilePath}.bak`;
      const jsonStr = JSON.stringify(serverDbState, null, 2);

      fs.writeFileSync(tempPath, jsonStr, 'utf-8');
      if (fs.existsSync(dbFilePath)) {
        try { fs.copyFileSync(dbFilePath, bakPath); } catch (e) {}
      }
      fs.renameSync(tempPath, dbFilePath);
    } catch (e) {}
  };

  function mergeTableData(existingArr: any[] = [], incomingArr: any[] = [], deletedIds: any[] = []) {
    const deletedSet = new Set((deletedIds || []).map(String));
    const map = new Map();

    if (Array.isArray(existingArr)) {
      for (const item of existingArr) {
        if (!item) continue;
        const key = item.id !== undefined ? String(item.id) : (item.tempId ? String(item.tempId) : JSON.stringify(item));
        if (!deletedSet.has(key)) {
          map.set(key, item);
        }
      }
    }

    if (Array.isArray(incomingArr)) {
      for (const item of incomingArr) {
        if (!item) continue;
        const key = item.id !== undefined ? String(item.id) : (item.tempId ? String(item.tempId) : JSON.stringify(item));
        if (!deletedSet.has(key)) {
          map.set(key, item);
        }
      }
    }

    return Array.from(map.values());
  }

  return {
    name: 'network-api-plugin',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // Explicitly serve Service Worker and Manifest with correct headers for PWA installability in dev mode
        const reqPath = req.url ? req.url.split('?')[0] : '';
        if (reqPath === '/sw.js') {
          const swFile = path.resolve(__dirname, 'public/sw.js');
          let swContent = '';
          if (fs.existsSync(swFile)) {
            swContent = fs.readFileSync(swFile, 'utf-8');
          } else {
            const fallbackSw = path.resolve(process.cwd(), 'public/sw.js');
            if (fs.existsSync(fallbackSw)) {
              swContent = fs.readFileSync(fallbackSw, 'utf-8');
            } else {
              swContent = `// Arka PWA Standalone Service Worker
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method === 'GET' && !e.request.url.includes('/api/')) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
  }
});`;
            }
          }
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Service-Worker-Allowed', '/');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.statusCode = 200;
          res.end(swContent);
          return;
        }

        if (reqPath === '/manifest.webmanifest' || reqPath === '/manifest.json') {
          const manifestFile = path.resolve(__dirname, reqPath === '/manifest.json' ? 'public/manifest.json' : 'public/manifest.webmanifest');
          let manifestContent = '';
          if (fs.existsSync(manifestFile)) {
            manifestContent = fs.readFileSync(manifestFile, 'utf-8');
          }
          res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.statusCode = 200;
          res.end(manifestContent);
          return;
        }

        if (
          !req.url?.startsWith('/api/network') &&
          !req.url?.startsWith('/api/db') &&
          !req.url?.startsWith('/api/bot/') &&
          !req.url?.startsWith('/api/snappfood/') &&
          !req.url?.startsWith('/api/pos-terminal/') &&
          !req.url?.startsWith('/api/license/') &&
          !req.url?.startsWith('/api/auth/') &&
          !req.url?.startsWith('/api/version')
        ) {
          return next();
        }

        const url = new URL(req.url, `http://${req.headers.host || 'localhost:3000'}`);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        // Dev-mode license endpoints (wired to real server-license.js)
        if (url.pathname === '/api/license/status' && req.method === 'GET') {
          const st = checkServerLicenseStatus();
          res.statusCode = 200;
          res.end(JSON.stringify({
            isActivated: Boolean(st.isActivated),
            machineId: st.machineId,
            activatedAt: st.activatedAt || null,
            licenseKey: st.isActivated ? st.licenseKey : null
          }));
          return;
        }

        if (url.pathname === '/api/license/activate' && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', () => {
            try {
              const { licenseKey } = JSON.parse(body || '{}');
              const result = activateServerLicense(licenseKey);
              res.statusCode = result.success ? 200 : 400;
              res.end(JSON.stringify(result));
            } catch (e: any) {
              res.statusCode = 500;
              res.end(JSON.stringify({ success: false, message: e?.message || 'License error' }));
            }
          });
          return;
        }

        if (url.pathname === '/api/auth/status' && req.method === 'GET') {
          const users = Array.isArray(serverDbState.data?.users) ? serverDbState.data.users : [];
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true, hasUsers: users.length > 0 }));
          return;
        }

        if (url.pathname === '/api/auth/login' && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', () => {
            try {
              const { username, password } = JSON.parse(body || '{}');
              const cleanUser = String(username || '').trim().toLowerCase();
              const cleanPass = String(password || '').trim();
              const users = Array.isArray(serverDbState.data?.users) ? serverDbState.data.users : [];
              const found = users.find((u: any) => String(u?.username || '').trim().toLowerCase() === cleanUser);
              if (!found) {
                res.statusCode = 401;
                res.end(JSON.stringify({ ok: false, message: 'نام کاربری یا رمز عبور اشتباه است.' }));
                return;
              }
              if (found.isActive === false) {
                res.statusCode = 403;
                res.end(JSON.stringify({ ok: false, message: 'این حساب کاربری غیرفعال شده است. با مدیر تماس بگیرید.' }));
                return;
              }
              let valid = false;
              const stored = String(found.password || '');
              if (stored.startsWith('scrypt$')) {
                const parts = stored.split('$');
                if (parts.length === 3) {
                  const derived = crypto.scryptSync(cleanPass, parts[1], 64);
                  const expected = Buffer.from(parts[2], 'hex');
                  valid = derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
                }
              } else {
                const a = Buffer.from(stored, 'utf8');
                const b = Buffer.from(cleanPass, 'utf8');
                valid = a.length === b.length && crypto.timingSafeEqual(a, b);
              }
              if (!valid) {
                res.statusCode = 401;
                res.end(JSON.stringify({ ok: false, message: 'نام کاربری یا رمز عبور اشتباه است.' }));
                return;
              }
              const { password: _pw, ...safeUser } = found;
              const token = crypto.randomBytes(24).toString('hex');
              res.statusCode = 200;
              res.end(JSON.stringify({ ok: true, user: safeUser, token }));
            } catch (e: any) {
              res.statusCode = 500;
              res.end(JSON.stringify({ ok: false, message: e?.message || 'Auth error' }));
            }
          });
          return;
        }

        if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        if (url.pathname === '/api/version' && req.method === 'GET') {
          res.statusCode = 200;
          res.end(JSON.stringify({ version: '1.2.4', lastUpdated: serverDbState.lastUpdated }));
          return;
        }

        // Live Server-Sent Events (SSE) Endpoint
        if (url.pathname === '/api/db/events' && req.method === 'GET') {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          (res as any).flushHeaders?.();

          res.write(`data: ${JSON.stringify({ type: 'CONNECTED', version: serverDbState.version, timestamp: Date.now() })}\n\n`);
          sseClients.push(res);

          const heartbeat = setInterval(() => {
            try {
              res.write(': heartbeat\n\n');
            } catch (e) {
              clearInterval(heartbeat);
            }
          }, 15000);

          req.on('close', () => {
            clearInterval(heartbeat);
            sseClients = sseClients.filter(c => c !== res);
          });
          return;
        }

        // DB Sync Endpoints for Central Server Database
        if (url.pathname === '/api/db/version' && req.method === 'GET') {
          res.statusCode = 200;
          res.end(JSON.stringify({
            status: 'ok',
            version: serverDbState.version,
            lastUpdated: serverDbState.lastUpdated
          }));
          return;
        }

        if (url.pathname === '/api/db/sync') {
          if (req.method === 'GET') {
            const isRawClean = !!(
              serverDbState.data && (
                serverDbState.data.isRawClean === true ||
                !Array.isArray(serverDbState.data.users) ||
                serverDbState.data.users.length === 0
              )
            );
            res.statusCode = 200;
            res.end(JSON.stringify({
              status: 'ok',
              version: serverDbState.version,
              lastUpdated: serverDbState.lastUpdated,
              isRawClean,
              data: serverDbState.data || {}
            }));
            return;
          }
          if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
              try {
                const payload = JSON.parse(body || '{}');
                const clientData = payload.data || {};
                const deleted = payload.deleted || {};

                const isServerClean = !!(
                  serverDbState.data && (
                    serverDbState.data.isRawClean === true ||
                    !Array.isArray(serverDbState.data.users) ||
                    serverDbState.data.users.length === 0
                  )
                );

                // If central server is in raw clean mode and an old un-reset client is trying to push stale pre-reset data
                if (isServerClean && !payload.isFirstAdminRegistration) {
                  const clientHasUsers = Array.isArray(clientData.users) && clientData.users.length > 0;
                  const clientHasMenu = Array.isArray(clientData.categories) && clientData.categories.length > 0;
                  if (clientHasUsers || clientHasMenu) {
                    res.statusCode = 200;
                    res.end(JSON.stringify({
                      status: 'rejected_server_raw_clean',
                      isRawClean: true,
                      version: serverDbState.version,
                      lastUpdated: serverDbState.lastUpdated
                    }));
                    return;
                  }
                }

                if (clientData && typeof clientData === 'object') {
                  if (payload.replaceAll === true) {
                    serverDbState.data = { ...clientData };
                  } else {
                    const allTableNames = new Set([
                      ...Object.keys(serverDbState.data || {}),
                      ...Object.keys(clientData),
                      ...Object.keys(deleted)
                    ]);

                    for (const tableName of allTableNames) {
                      const incomingTable = clientData[tableName];
                      const existingTable = serverDbState.data[tableName] || [];
                      const deletedIds = deleted[tableName] || [];

                      if (Array.isArray(incomingTable) || deletedIds.length > 0) {
                        serverDbState.data[tableName] = mergeTableData(existingTable, incomingTable, deletedIds);
                      }
                    }
                  }

                  if (Array.isArray(serverDbState.data.users) && serverDbState.data.users.length > 0) {
                    delete serverDbState.data.isRawClean;
                  }

                  serverDbState.version = (serverDbState.version || 0) + 1;
                  serverDbState.lastUpdated = Date.now();
                  saveDevDb();
                  broadcastDbChange();
                }

                res.statusCode = 200;
                res.end(JSON.stringify({
                  status: 'ok',
                  version: serverDbState.version,
                  lastUpdated: serverDbState.lastUpdated,
                  isRawClean: !!(serverDbState.data && serverDbState.data.isRawClean)
                }));
              } catch (e) {
                res.statusCode = 500;
                res.end(JSON.stringify({ error: 'Failed to sync database' }));
              }
            });
            return;
          }
        }

        if (url.pathname === '/api/db/reset' && req.method === 'POST') {
          serverDbState = {
            version: (serverDbState.version || 0) + 1,
            lastUpdated: Date.now(),
            data: {
              isRawClean: true,
              categories: [],
              menuItems: [],
              orders: [],
              settings: [],
              customers: [],
              users: [],
              expenses: [],
              employees: [],
              salaryPayments: [],
              restaurantTables: [],
              networkOrders: [],
              warehouses: [],
              rawMaterialCategories: [],
              rawMaterials: [],
              warehouseStocks: [],
              warehouseTransfers: [],
              stockTransactions: [],
              recipes: [],
              chatMessages: [],
              systemNotifications: [],
              bankAccounts: [],
              cashBoxes: [],
              chequeBooks: [],
              cheques: [],
              financialTransactions: [],
              customerWalletTransactions: [],
              chartOfAccounts: [],
              journalEntries: []
            }
          };
          saveDevDb();
          broadcastDbChange(true);
          res.statusCode = 200;
          res.end(JSON.stringify({ status: 'ok', message: 'Central database reset successful to 100% raw clean state' }));
          return;
        }

        // 1. GET /api/network/info
        if (url.pathname === '/api/network/info' && req.method === 'GET') {
          const nets = os.networkInterfaces();
          const localIps: string[] = [];
          for (const name of Object.keys(nets)) {
            for (const net of nets[name] || []) {
              if (net.family === 'IPv4' && !net.internal) {
                localIps.push(net.address);
              }
            }
          }
          res.statusCode = 200;
          res.end(JSON.stringify({
            status: 'ok',
            localIps: localIps.length > 0 ? localIps : ['127.0.0.1'],
            port: 3000,
            host: req.headers.host,
            timestamp: Date.now()
          }));
          return;
        }

        // 2. GET & POST /api/network/menu (Unified with serverDbState)
        if (url.pathname === '/api/network/menu') {
          if (req.method === 'GET') {
            res.statusCode = 200;
            res.end(JSON.stringify({
              categories: serverDbState.data.categories || [],
              menuItems: serverDbState.data.menuItems || []
            }));
            return;
          }
          if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
              try {
                const bodyJson = JSON.parse(body || '{}');
                if (Array.isArray(bodyJson.categories)) {
                  serverDbState.data.categories = bodyJson.categories;
                }
                if (Array.isArray(bodyJson.menuItems)) {
                  serverDbState.data.menuItems = bodyJson.menuItems;
                }
                serverDbState.version = (serverDbState.version || 0) + 1;
                serverDbState.lastUpdated = Date.now();
                saveDevDb();
                broadcastDbChange();
                res.statusCode = 200;
                res.end(JSON.stringify({ status: 'ok', count: (serverDbState.data.menuItems || []).length }));
              } catch (e) {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: 'Invalid JSON' }));
              }
            });
            return;
          }
        }

        // 3. GET & POST /api/network/orders (Unified with serverDbState)
        if (url.pathname === '/api/network/orders') {
          if (req.method === 'GET') {
            res.statusCode = 200;
            res.end(JSON.stringify(serverDbState.data.networkOrders || []));
            return;
          }
          if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
              try {
                const orderData = JSON.parse(body);
                orderData.id = orderData.id || Date.now();
                orderData.createdAt = orderData.createdAt || new Date().toISOString();
                orderData.status = orderData.status || 'pending';
                if (!Array.isArray(serverDbState.data.networkOrders)) {
                  serverDbState.data.networkOrders = [];
                }
                const existingIdx = serverDbState.data.networkOrders.findIndex(
                  (o: any) => (orderData.tempId && o.tempId === orderData.tempId) || (orderData.id && o.id === orderData.id)
                );
                if (existingIdx >= 0) {
                  serverDbState.data.networkOrders[existingIdx] = { ...serverDbState.data.networkOrders[existingIdx], ...orderData };
                } else {
                  serverDbState.data.networkOrders.unshift(orderData);
                }
                if (serverDbState.data.networkOrders.length > 200) {
                  serverDbState.data.networkOrders.pop();
                }

                if (!Array.isArray(serverDbState.data.systemNotifications)) {
                  serverDbState.data.systemNotifications = [];
                }
                const hasNotif = serverDbState.data.systemNotifications.some(
                  (n: any) => n && n.type === 'new_order' && (
                    (orderData.tempId && n.metadata?.tempId === orderData.tempId) ||
                    (orderData.id && n.metadata?.orderId === orderData.id)
                  )
                );
                if (!hasNotif) {
                  const itemsLen = Array.isArray(orderData.items) ? orderData.items.length : 0;
                  const subtotalNum = Number(orderData.subtotal || 0);
                  serverDbState.data.systemNotifications.unshift({
                    id: Date.now() + Math.floor(Math.random() * 1000),
                    type: 'new_order',
                    title: `سفارش جدید از ${orderData.tableTitle || `میز ${orderData.tableNumber || 1}`}`,
                    message: `${itemsLen} قلم کالا به ارزش ${subtotalNum.toLocaleString('en-US')} ثبت شد.`,
                    category: `order-${orderData.tempId || orderData.id}`,
                    targetTab: 'pos',
                    metadata: { orderId: orderData.id, tempId: orderData.tempId },
                    isRead: false,
                    createdAt: orderData.createdAt
                  });
                }

                serverDbState.version = (serverDbState.version || 0) + 1;
                serverDbState.lastUpdated = Date.now();
                saveDevDb();
                broadcastDbChange();
                res.statusCode = 201;
                res.end(JSON.stringify({ status: 'ok', order: orderData }));
              } catch (e) {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: 'Invalid JSON' }));
              }
            });
            return;
          }
        }

        // 4. POST /api/network/orders/status
        if (url.pathname === '/api/network/orders/status' && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', () => {
            try {
              const {
                id,
                tempId,
                status,
                completedOrderId,
                completedInvoiceNumber,
                customerName,
                customerPhone,
                customerSubscriptionCode
              } = JSON.parse(body);
              if (Array.isArray(serverDbState.data.networkOrders)) {
                const found = serverDbState.data.networkOrders.find(
                  (o: any) =>
                    (id !== undefined && id !== null && (o.id === id || o.tempId === id)) ||
                    (tempId && o.tempId === tempId)
                );
                if (found) {
                  if (found.status === 'completed' && status !== 'completed') {
                    res.statusCode = 200;
                    res.end(JSON.stringify({
                      status: 'already_completed',
                      completedOrderId: found.completedOrderId,
                      completedInvoiceNumber: found.completedInvoiceNumber
                    }));
                    return;
                  }

                  found.status = status;
                  if (status === 'accepted' && !found.acceptedAt) found.acceptedAt = new Date().toISOString();
                  if (status === 'completed' && !found.completedAt) found.completedAt = new Date().toISOString();
                  if (completedOrderId !== undefined) found.completedOrderId = completedOrderId;
                  if (completedInvoiceNumber !== undefined) found.completedInvoiceNumber = completedInvoiceNumber;
                  if (customerName) found.customerName = customerName;
                  if (customerPhone) found.customerPhone = customerPhone;
                  if (customerSubscriptionCode) found.customerSubscriptionCode = customerSubscriptionCode;

                  if (Array.isArray(serverDbState.data.systemNotifications) && (status === 'accepted' || status === 'completed' || status === 'rejected')) {
                    for (const n of serverDbState.data.systemNotifications) {
                      if (n && n.type === 'new_order' && ((found.tempId && n.metadata?.tempId === found.tempId) || (found.id && n.metadata?.orderId === found.id))) {
                        n.isRead = true;
                      }
                    }
                  }

                  serverDbState.version = (serverDbState.version || 0) + 1;
                  serverDbState.lastUpdated = Date.now();
                  saveDevDb();
                  broadcastDbChange();
                }
              }
              res.statusCode = 200;
              res.end(JSON.stringify({ status: 'ok' }));
            } catch (e) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Invalid JSON' }));
            }
          });
          return;
        }

        // 5. POST & GET /api/network/waiter-call
        if (url.pathname === '/api/network/waiter-call') {
          if (req.method === 'GET') {
            res.statusCode = 200;
            res.end(JSON.stringify(serverDbState.data.waiterCalls || []));
            return;
          }
          if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
              try {
                const callData = JSON.parse(body);
                callData.id = Date.now();
                callData.createdAt = new Date().toISOString();
                if (!Array.isArray(serverDbState.data.waiterCalls)) {
                  serverDbState.data.waiterCalls = [];
                }
                serverDbState.data.waiterCalls.unshift(callData);
                if (serverDbState.data.waiterCalls.length > 50) {
                  serverDbState.data.waiterCalls.pop();
                }
                serverDbState.version = (serverDbState.version || 0) + 1;
                serverDbState.lastUpdated = Date.now();
                saveDevDb();
                broadcastDbChange();
                res.statusCode = 201;
                res.end(JSON.stringify({ status: 'ok' }));
              } catch (e) {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: 'Invalid JSON' }));
              }
            });
            return;
          }
        }

        // 5b. Customer Club Portal API (/api/network/customer-portal & /api/network/customer-portal/request)
        if (url.pathname === '/api/network/customer-portal' && req.method === 'GET') {
          const q = String(url.searchParams.get('q') || '').trim();
          const customers = serverDbState.data.customers || [];
          const customer = customers.find(
            (c: any) => String(c.subscriptionCode || '').trim() === q || String(c.phone || '').trim() === q
          );
          if (!customer) {
            res.statusCode = 200;
            res.end(JSON.stringify({ customer: null, orders: [], walletTransactions: [] }));
            return;
          }
          const allOrders = serverDbState.data.orders || [];
          const orders = allOrders
            .filter(
              (o: any) =>
                o.customerId === customer.id ||
                (customer.phone && o.customerPhone === customer.phone) ||
                (customer.subscriptionCode && o.customerSubscriptionCode === customer.subscriptionCode)
            )
            .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

          const allTxns = serverDbState.data.customerWalletTransactions || [];
          const walletTransactions = allTxns
            .filter((t: any) => t.customerId === customer.id)
            .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

          res.statusCode = 200;
          res.end(JSON.stringify({ customer, orders, walletTransactions }));
          return;
        }

        if (url.pathname === '/api/network/customer-portal/request' && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', () => {
            try {
              const reqBody = JSON.parse(body || '{}');
              const { type, subscriptionCode, phone, name, amount, trackingCode } = reqBody;
              if (!Array.isArray(serverDbState.data.systemNotifications)) {
                serverDbState.data.systemNotifications = [];
              }
              const notifTitle =
                type === 'wallet_topup'
                  ? `درخواست شارژ کیف پول مشترک #${subscriptionCode || ''}`
                  : `درخواست خرید مشترک #${subscriptionCode || ''}`;
              const notifMsg =
                type === 'wallet_topup'
                  ? `${name || 'مشترک'} (${phone || ''}) درخواست شارژ کیف پول به مبلغ ${Number(amount || 0).toLocaleString('fa-IR')} ثبت کرد.${trackingCode ? ` کد پیگیری: ${trackingCode}` : ''}`
                  : `${name || 'مشترک'} درخواست سفارش جدید ثبت نمود.`;
              serverDbState.data.systemNotifications.unshift({
                id: Date.now(),
                type: 'new_order',
                title: notifTitle,
                message: notifMsg,
                category: `club-${subscriptionCode || Date.now()}`,
                targetTab: 'customers',
                isRead: false,
                createdAt: new Date().toISOString()
              });
              serverDbState.version = (serverDbState.version || 0) + 1;
              serverDbState.lastUpdated = Date.now();
              saveDevDb();
              broadcastDbChange();
              res.statusCode = 200;
              res.end(JSON.stringify({ status: 'ok' }));
            } catch (e) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Invalid JSON' }));
            }
          });
          return;
        }

        // 6. Bot API Proxies (Telegram & Bale)
        if (url.pathname.startsWith('/api/bot/')) {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', async () => {
            try {
              const data = body ? JSON.parse(body) : {};

              if (url.pathname === '/api/bot/telegram/send') {
                const tgRes = await fetch(`https://api.telegram.org/bot${data.token}/sendMessage`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ chat_id: data.chatId, text: data.text, parse_mode: 'HTML' })
                });
                const tgData = await tgRes.json();
                res.statusCode = tgRes.ok ? 200 : 400;
                res.end(JSON.stringify(tgData));
                return;
              }

              if (url.pathname === '/api/bot/telegram/document') {
                const formData = new FormData();
                formData.append('chat_id', data.chatId);
                formData.append('document', new Blob([data.fileContent], { type: 'application/json' }), data.fileName || 'backup.json');
                if (data.caption) formData.append('caption', data.caption);
                formData.append('parse_mode', 'HTML');

                const tgRes = await fetch(`https://api.telegram.org/bot${data.token}/sendDocument`, {
                  method: 'POST',
                  body: formData
                });
                const tgData = await tgRes.json();
                res.statusCode = tgRes.ok ? 200 : 400;
                res.end(JSON.stringify(tgData));
                return;
              }

              if (url.pathname === '/api/bot/bale/send') {
                const baleRes = await fetch(`https://tapi.bale.ai/bot${data.token}/sendMessage`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ chat_id: data.chatId, text: data.text })
                });
                const baleData = await baleRes.json();
                res.statusCode = baleRes.ok ? 200 : 400;
                res.end(JSON.stringify(baleData));
                return;
              }

              if (url.pathname === '/api/bot/bale/document') {
                const formData = new FormData();
                formData.append('chat_id', data.chatId);
                formData.append('document', new Blob([data.fileContent], { type: 'application/json' }), data.fileName || 'backup.json');
                if (data.caption) formData.append('caption', data.caption);

                const baleRes = await fetch(`https://tapi.bale.ai/bot${data.token}/sendDocument`, {
                  method: 'POST',
                  body: formData
                });
                const baleData = await baleRes.json();
                res.statusCode = baleRes.ok ? 200 : 400;
                res.end(JSON.stringify(baleData));
                return;
              }

              res.statusCode = 404;
              res.end(JSON.stringify({ error: 'Endpoint not found' }));
            } catch (err: any) {
              res.statusCode = 500;
              res.end(JSON.stringify({ error: err.message || 'Bot proxy error' }));
            }
          });
          return;
        }

        // 6. SnappFood Webhook & API Endpoints
        if (url.pathname.startsWith('/api/snappfood/')) {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', async () => {
            try {
              const data = body ? JSON.parse(body) : {};

              // Webhook Receiver (Snappfood sends new order)
              if (url.pathname === '/api/snappfood/webhook' && req.method === 'POST') {
                res.statusCode = 200;
                res.end(JSON.stringify({
                  status: 'success',
                  resultCode: 0,
                  message: 'Order received and queued in Arka POS system',
                  receivedAt: new Date().toISOString(),
                  orderCode: data.orderCode || data.id || 'SF-NEW'
                }));
                return;
              }

              // Accept Order API
              if (url.pathname === '/api/snappfood/accept' && req.method === 'POST') {
                res.statusCode = 200;
                res.end(JSON.stringify({
                  status: 'success',
                  resultCode: 0,
                  message: `سفارش #${data.orderCode} با موفقیت در اسنپ‌فود تایید شد (زمان پخت: ${data.prepTimeMinutes || 25} دقیقه)`,
                  orderCode: data.orderCode,
                  prepTime: data.prepTimeMinutes || 25
                }));
                return;
              }

              // Status probe
              if (url.pathname === '/api/snappfood/status') {
                res.statusCode = 200;
                res.end(JSON.stringify({
                  status: 'connected',
                  gateway: 'Arka SnappFood Bridge v1.2.0',
                  timestamp: Date.now()
                }));
                return;
              }

              res.statusCode = 404;
              res.end(JSON.stringify({ error: 'Snappfood endpoint not found' }));
            } catch (e: any) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Invalid JSON payload' }));
            }
          });
          return;
        }

        // 7. Iranian LAN Bank POS Terminal Bridge
        if (url.pathname.startsWith('/api/pos-terminal/')) {
          if (url.pathname === '/api/pos-terminal/drivers' && req.method === 'GET') {
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, drivers: IRANIAN_POS_DRIVERS }));
            return;
          }

          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', async () => {
            try {
              const payload = body ? JSON.parse(body) : {};

              if (url.pathname === '/api/pos-terminal/test' && req.method === 'POST') {
                const result = await testPosTerminalConnection(payload);
                res.statusCode = 200;
                res.end(JSON.stringify(result));
                return;
              }

              if (url.pathname === '/api/pos-terminal/scan' && req.method === 'POST') {
                const result = await scanLanPosTerminals({ customSubnetBase: payload.customSubnetBase });
                res.statusCode = 200;
                res.end(JSON.stringify(result));
                return;
              }

              if (url.pathname === '/api/pos-terminal/pay' && req.method === 'POST') {
                const result = await sendAmountToPosTerminal(payload);
                res.statusCode = 200;
                res.end(JSON.stringify(result));
                return;
              }

              res.statusCode = 404;
              res.end(JSON.stringify({ error: 'POS terminal endpoint not found' }));
            } catch (err: any) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, status: 'error', message: err?.message || 'خطا در ارتباط با کارتخوان' }));
            }
          });
          return;
        }

        next();
      });
    }
  };
}

export default defineConfig(() => {
  return {
    base: '/',
    plugins: [
      react(),
      tailwindcss(),
      networkApiPlugin()
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
      dedupe: ['react', 'react-dom'],
    },
    optimizeDeps: {
      include: ['react', 'react-dom', 'react/jsx-runtime'],
    },
    build: {
      chunkSizeWarningLimit: 2000,
      sourcemap: false,
      minify: 'esbuild' as const,
      cssCodeSplit: true,
      rollupOptions: {
        maxParallelFileOps: 2,
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom'],
            'vendor-icons': ['lucide-react'],
            'vendor-utils': ['xlsx', 'date-fns', 'date-fns-jalali', 'dexie', 'dexie-react-hooks'],
          }
        }
      }
    },
    preview: {
      allowedHosts: true as true,
    },
    server: {
      allowedHosts: true as true,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
