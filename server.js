require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT || 10000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const FILE_DIR = path.join(DATA_DIR, "uploads");
const DB_FILE = path.join(DATA_DIR, "store.json");
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const OWNER_USERNAME = (process.env.OWNER_USERNAME || "").trim();
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || "";
const API_URL = (process.env.TREXHUB_API_URL || "https://bloxfruit-boss-api-hi67.onrender.com").replace(/\/+$/, "");
const API_KEY_HEADER = process.env.TREXHUB_API_KEY_HEADER || "x-api-key";
const IS_PROD = process.env.NODE_ENV === "production";
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_STORAGE_MB = Number(process.env.MAX_STORAGE_MB || 500);
if (!Number.isFinite(MAX_STORAGE_MB) || MAX_STORAGE_MB < 50 || MAX_STORAGE_MB > 100000) throw new Error("MAX_STORAGE_MB must be between 50 and 100000.");
const MAX_STORAGE_BYTES = MAX_STORAGE_MB * 1024 * 1024;
const PERMISSIONS = ["files.read", "files.upload", "files.delete", "boss.manage", "webhooks.manage", "users.read", "logs.read"];
const EMPTY_STORE = () => ({ users: [], files: [], logs: [], webhooks: [], bosses: [], sessions: [] });

fs.mkdirSync(FILE_DIR, { recursive: true, mode: 0o700 });
if (IS_PROD) {
  if (SESSION_SECRET.length < 48) throw new Error("SESSION_SECRET must be at least 48 characters.");
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(OWNER_USERNAME) || OWNER_PASSWORD.length < 14) {
    throw new Error("Set a valid OWNER_USERNAME and OWNER_PASSWORD (minimum 14 characters) in Render Environment.");
  }
  if (!/^https:\/\//i.test(API_URL)) throw new Error("TREXHUB_API_URL must use HTTPS.");
}

function readStore() {
  if (!fs.existsSync(DB_FILE)) return EMPTY_STORE();
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    for (const key of Object.keys(EMPTY_STORE())) if (!Array.isArray(parsed[key])) parsed[key] = [];
    return parsed;
  } catch (error) {
    // Never silently replace a corrupt database with an empty one.
    throw new Error(`Cannot read ${DB_FILE}; refusing to overwrite existing data: ${error.message}`);
  }
}
let store = readStore();
function saveStore() {
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  const fd = fs.openSync(tmp, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, DB_FILE);
}
function log(actor, action, detail = "") {
  store.logs.unshift({ id: crypto.randomUUID(), actor, action, detail: String(detail).slice(0, 240), at: new Date().toISOString() });
  store.logs = store.logs.slice(0, 500);
  saveStore();
}
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString("hex") };
}
function verifyPassword(password, user) {
  try {
    const expected = Buffer.from(user.hash, "hex");
    const candidate = crypto.scryptSync(password, user.salt, 64);
    return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected);
  } catch { return false; }
}
function safeUser(u) {
  return { id: u.id, username: u.username, role: u.role, permissions: u.permissions || [], active: u.active !== false, createdAt: u.createdAt };
}
if (!store.users.some(u => u.role === "owner") && OWNER_USERNAME && OWNER_PASSWORD) {
  const p = hashPassword(OWNER_PASSWORD);
  store.users.push({ id: crypto.randomUUID(), username: OWNER_USERNAME, ...p, role: "owner", permissions: ["*"], active: true, createdAt: new Date().toISOString() });
  saveStore();
}

function sign(value) { return crypto.createHmac("sha256", SESSION_SECRET || "local-development-secret-change-me").update(value).digest("hex"); }
function safeEqual(a, b) {
  const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function cookieValue(req, name) {
  const part = (req.headers.cookie || "").split(";").map(v => v.trim()).find(v => v.startsWith(`${name}=`));
  if (!part) return "";
  try { return decodeURIComponent(part.slice(name.length + 1)); } catch { return ""; }
}
function setCookie(res, name, value, options = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`, "Path=/", "SameSite=Strict", `Max-Age=${Math.floor((options.maxAge || SESSION_MS) / 1000)}`];
  if (options.httpOnly) bits.push("HttpOnly");
  if (IS_PROD) bits.push("Secure");
  res.append("Set-Cookie", bits.join("; "));
}
function clearCookie(res, name, httpOnly = false) {
  const bits = [`${name}=`, "Path=/", "SameSite=Strict", "Max-Age=0"];
  if (httpOnly) bits.push("HttpOnly");
  if (IS_PROD) bits.push("Secure");
  res.append("Set-Cookie", bits.join("; "));
}
function setSession(res, user) {
  const sid = crypto.randomBytes(32).toString("hex");
  const csrf = crypto.randomBytes(24).toString("hex");
  const exp = Date.now() + SESSION_MS;
  store.sessions = store.sessions.filter(s => s.exp > Date.now());
  store.sessions.push({ sid, userId: user.id, exp, csrfHash: crypto.createHash("sha256").update(csrf).digest("hex") });
  saveStore();
  const payload = `${sid}.${exp}`;
  setCookie(res, "th_session", `${payload}.${sign(payload)}`, { httpOnly: true, maxAge: SESSION_MS });
  setCookie(res, "th_csrf", csrf, { maxAge: SESSION_MS });
}
function currentSession(req) {
  const value = cookieValue(req, "th_session");
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [sid, expText, signature] = parts;
  const exp = Number(expText);
  if (!Number.isSafeInteger(exp) || exp <= Date.now() || !safeEqual(signature, sign(`${sid}.${expText}`))) return null;
  const session = store.sessions.find(s => s.sid === sid && s.exp === exp && s.exp > Date.now());
  if (!session) return null;
  const user = store.users.find(u => u.id === session.userId && u.active !== false);
  return user ? { user, session } : null;
}
function auth(req, res, next) {
  const found = currentSession(req);
  if (!found) return res.status(401).json({ error: "Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại." });
  req.user = found.user; req.session = found.session; next();
}
function csrf(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const token = req.get("x-csrf-token") || "";
  const cookie = cookieValue(req, "th_csrf");
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  if (!token || !cookie || !safeEqual(token, cookie) || !safeEqual(hash, req.session.csrfHash)) {
    return res.status(403).json({ error: "Yêu cầu không hợp lệ (CSRF). Hãy tải lại trang và thử lại." });
  }
  next();
}
function owner(req, res, next) {
  if (req.user.role !== "owner") return res.status(403).json({ error: "Chỉ Owner được phép thực hiện." });
  next();
}
function can(permission) {
  return (req, res, next) => {
    const granted = req.user.role === "owner" || (req.user.permissions || []).includes("*") || (req.user.permissions || []).includes(permission);
    if (granted) return next();
    res.status(403).json({ error: "Bạn chưa được cấp quyền này." });
  };
}
function cleanText(value, max = 100) { return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max); }

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"], scriptSrc: ["'self'"], imgSrc: ["'self'", "data:"],
    connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"]
  }}
}));
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: false, limit: "64kb" }));
app.use((req, res, next) => { res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer"); next(); });
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: true, legacyHeaders: false, message: { error: "Quá nhiều lần thử. Hãy đợi 15 phút rồi thử lại." } }));

app.get("/api/health", (req, res) => res.json({ ok: true, service: "TREXHUB Dashboard", time: new Date().toISOString() }));
app.get("/api/me", auth, (req, res) => res.json({ user: safeUser(req.user) }));
app.post("/api/auth/login", (req, res) => {
  const username = cleanText(req.body.username, 32);
  const password = String(req.body.password || "");
  const user = store.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user || user.active === false || !verifyPassword(password, user)) return res.status(401).json({ error: "Tên đăng nhập hoặc mật khẩu không đúng." });
  setSession(res, user); log(user.username, "LOGIN"); res.json({ user: safeUser(user) });
});
app.post("/api/auth/logout", auth, csrf, (req, res) => {
  store.sessions = store.sessions.filter(s => s.sid !== req.session.sid);
  saveStore(); clearCookie(res, "th_session", true); clearCookie(res, "th_csrf");
  log(req.user.username, "LOGOUT"); res.json({ ok: true });
});
app.use("/api", (req, res, next) => {
  if (req.path === "/health" || req.path === "/auth/login") return next();
  auth(req, res, err => { if (err) return next(err); csrf(req, res, next); });
});
app.get("/api/dashboard", (req, res) => res.json({
  stats: { users: store.users.length, admins: store.users.filter(u => u.role === "admin" && u.active !== false).length,
    files: store.files.length, webhooks: store.webhooks.length, bosses: store.bosses.length,
    storageBytes: store.files.reduce((n, f) => n + (Number(f.size) || 0), 0) },
  recent: store.logs.slice(0, 8), role: req.user.role, permissions: req.user.permissions || []
}));

// Upload validation: extension allowlist, size/count limits, content checks and random storage names.
const allowed = new Set([".lua", ".txt", ".json", ".zip", ".png", ".jpg", ".jpeg", ".webp", ".cfg"]);
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, FILE_DIR),
    filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 10, fields: 5, parts: 15 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!allowed.has(ext)) return cb(new Error("Định dạng tệp chưa được hỗ trợ."));
    cb(null, true);
  }
});
function validFileContent(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  const fd = fs.openSync(file.path, "r"); const head = Buffer.alloc(16);
  try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (ext === ".png") return head.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if ([".jpg", ".jpeg"].includes(ext)) return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (ext === ".webp") return head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP";
  if (ext === ".zip") return head[0] === 0x50 && head[1] === 0x4b && [0x03,0x05,0x07].includes(head[2]);
  const content = fs.readFileSync(file.path);
  if (content.includes(0)) return false;
  if (ext === ".json") { try { JSON.parse(content.toString("utf8")); } catch { return false; } }
  return true;
}
app.get("/api/files", can("files.read"), (req, res) => res.json(store.files.map(({ storedName, ...f }) => f)));
app.post("/api/files", can("files.upload"), (req, res, next) => upload.array("files", 10)(req, res, err => {
  if (err) return next(err);
  const files = req.files || [];
  const bad = files.filter(f => !validFileContent(f));
  if (bad.length) {
    for (const f of files) try { fs.unlinkSync(f.path); } catch {}
    return res.status(400).json({ error: "Nội dung tệp không khớp định dạng hoặc tệp bị lỗi. Không có tệp nào được lưu." });
  }
  const currentBytes = store.files.reduce((n, f) => n + (Number(f.size) || 0), 0);
  const incomingBytes = files.reduce((n, f) => n + f.size, 0);
  if (currentBytes + incomingBytes > MAX_STORAGE_BYTES) {
    for (const f of files) try { fs.unlinkSync(f.path); } catch {}
    return res.status(413).json({ error: `Đã vượt giới hạn lưu trữ ${Math.round(MAX_STORAGE_BYTES / 1024 / 1024)} MB. Hãy xóa bớt tệp trước khi upload.` });
  }
  const category = cleanText(req.body.category || "Other Files", 50) || "Other Files";
  const created = files.map(f => ({ id: crypto.randomUUID(), name: path.basename(f.originalname).slice(0, 180), storedName: f.filename,
    size: f.size, category, uploadedBy: req.user.username, uploadedAt: new Date().toISOString() }));
  store.files.unshift(...created); saveStore(); log(req.user.username, "UPLOAD", `${created.length} file(s)`);
  res.json({ files: created.map(({ storedName, ...f }) => f) });
}));
app.get("/api/files/:id/download", can("files.read"), (req, res) => {
  const f = store.files.find(x => x.id === req.params.id);
  if (!f) return res.status(404).json({ error: "Không tìm thấy tệp." });
  const full = path.join(FILE_DIR, path.basename(f.storedName));
  if (!fs.existsSync(full)) return res.status(404).json({ error: "Tệp không còn trên ổ lưu trữ." });
  res.download(full, f.name, { headers: { "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` } });
});
app.delete("/api/files/:id", can("files.delete"), (req, res) => {
  const i = store.files.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Không tìm thấy tệp." });
  const [f] = store.files.splice(i, 1); const full = path.join(FILE_DIR, path.basename(f.storedName));
  if (fs.existsSync(full)) fs.unlinkSync(full);
  saveStore(); log(req.user.username, "DELETE_FILE", f.name); res.json({ ok: true });
});

app.get("/api/users", can("users.read"), (req, res) => res.json(store.users.map(safeUser)));
app.post("/api/users", owner, (req, res) => {
  const username = cleanText(req.body.username, 32); const password = String(req.body.password || "");
  const permissions = Array.isArray(req.body.permissions) ? [...new Set(req.body.permissions.filter(p => PERMISSIONS.includes(p)))] : [];
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) return res.status(400).json({ error: "Username phải dài 3–32 ký tự và chỉ gồm chữ, số, _, . hoặc -." });
  if (password.length < 14) return res.status(400).json({ error: "Mật khẩu Admin phải có ít nhất 14 ký tự." });
  if (store.users.some(u => u.username.toLowerCase() === username.toLowerCase())) return res.status(409).json({ error: "Username đã tồn tại." });
  const p = hashPassword(password); const user = { id: crypto.randomUUID(), username, ...p, role: "admin", permissions, active: true, createdAt: new Date().toISOString() };
  store.users.push(user); saveStore(); log(req.user.username, "CREATE_ADMIN", username); res.json({ user: safeUser(user) });
});
app.patch("/api/users/:id", owner, (req, res) => {
  const u = store.users.find(x => x.id === req.params.id && x.role === "admin");
  if (!u) return res.status(404).json({ error: "Không tìm thấy Admin." });
  if (Array.isArray(req.body.permissions)) u.permissions = [...new Set(req.body.permissions.filter(p => PERMISSIONS.includes(p)))];
  if (typeof req.body.active === "boolean") u.active = req.body.active;
  if (typeof req.body.password === "string" && req.body.password.length) {
    if (req.body.password.length < 14) return res.status(400).json({ error: "Mật khẩu mới cần ít nhất 14 ký tự." });
    Object.assign(u, hashPassword(req.body.password));
    store.sessions = store.sessions.filter(s => s.userId !== u.id);
  }
  if (req.body.active === false) store.sessions = store.sessions.filter(s => s.userId !== u.id);
  saveStore(); log(req.user.username, "UPDATE_ADMIN", u.username); res.json({ user: safeUser(u) });
});
app.delete("/api/users/:id", owner, (req, res) => {
  const i = store.users.findIndex(x => x.id === req.params.id && x.role === "admin");
  if (i < 0) return res.status(404).json({ error: "Không tìm thấy Admin." });
  const [u] = store.users.splice(i, 1); store.sessions = store.sessions.filter(s => s.userId !== u.id);
  saveStore(); log(req.user.username, "DELETE_ADMIN", u.username); res.json({ ok: true });
});
app.get("/api/logs", can("logs.read"), (req, res) => res.json(store.logs.slice(0, 200)));

app.get("/api/bosses", can("boss.manage"), (req, res) => res.json(store.bosses));
app.get("/api/bosses/options", can("webhooks.manage"), (req, res) => res.json(store.bosses.map(({ id, name, enabled }) => ({ id, name, enabled }))));
app.post("/api/bosses", can("boss.manage"), (req, res) => {
  const name = cleanText(req.body.name, 80);
  if (!name) return res.status(400).json({ error: "Nhập tên Boss." });
  if (store.bosses.some(b => b.name.toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: "Boss này đã tồn tại." });
  const item = { id: crypto.randomUUID(), name, enabled: true, createdAt: new Date().toISOString() };
  store.bosses.unshift(item); saveStore(); log(req.user.username, "ADD_BOSS", name); res.json(item);
});
app.patch("/api/bosses/:id", can("boss.manage"), (req, res) => {
  const boss = store.bosses.find(b => b.id === req.params.id);
  if (!boss) return res.status(404).json({ error: "Không tìm thấy Boss." });
  if (typeof req.body.enabled === "boolean") boss.enabled = req.body.enabled;
  if (typeof req.body.name === "string") { const name = cleanText(req.body.name, 80); if (!name) return res.status(400).json({ error: "Tên Boss không hợp lệ." }); boss.name = name; }
  saveStore(); log(req.user.username, "UPDATE_BOSS", boss.name); res.json(boss);
});
app.delete("/api/bosses/:id", can("boss.manage"), (req, res) => {
  const i = store.bosses.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Không tìm thấy Boss." });
  const [b] = store.bosses.splice(i, 1); store.webhooks = store.webhooks.filter(w => w.bossId !== b.id);
  saveStore(); log(req.user.username, "DELETE_BOSS", b.name); res.json({ ok: true });
});
app.get("/api/webhooks", can("webhooks.manage"), (req, res) => res.json(store.webhooks.map(w => ({ id: w.id, bossId: w.bossId, label: w.label, configured: true }))));
app.post("/api/webhooks", can("webhooks.manage"), (req, res) => {
  const boss = store.bosses.find(b => b.id === req.body.bossId); const url = String(req.body.url || "").trim();
  if (!boss || !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(url)) return res.status(400).json({ error: "Boss không hợp lệ hoặc URL Webhook không đúng định dạng." });
  const item = { id: crypto.randomUUID(), bossId: boss.id, label: cleanText(req.body.label || boss.name, 80), url };
  store.webhooks = store.webhooks.filter(w => w.bossId !== boss.id); store.webhooks.push(item);
  saveStore(); log(req.user.username, "SET_WEBHOOK", boss.name); res.json({ id: item.id, bossId: item.bossId, label: item.label, configured: true });
});
app.delete("/api/webhooks/:id", can("webhooks.manage"), (req, res) => {
  const i = store.webhooks.findIndex(w => w.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Không tìm thấy Webhook." });
  store.webhooks.splice(i, 1); saveStore(); log(req.user.username, "DELETE_WEBHOOK"); res.json({ ok: true });
});

// Only a read-only homepage reachability check is enabled until the upstream API contract is supplied.
app.get("/api/upstream/status", async (req, res) => {
  try {
    const response = await fetch(API_URL, { headers: process.env.TREXHUB_API_KEY ? { [API_KEY_HEADER]: process.env.TREXHUB_API_KEY } : {}, signal: AbortSignal.timeout(8000), redirect: "error" });
    res.json({ reachable: response.ok, status: response.status, url: API_URL, note: "Chỉ kiểm tra trang chủ; endpoint quản lý dữ liệu chưa được xác minh." });
  } catch { res.json({ reachable: false, url: API_URL, note: "Không thể kết nối tới trang chủ API." }); }
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    const message = err.code === "LIMIT_FILE_SIZE" ? "Mỗi tệp tối đa 20 MB." : err.code === "LIMIT_FILE_COUNT" ? "Tối đa 10 tệp mỗi lần." : "Upload không hợp lệ.";
    return res.status(400).json({ error: message });
  }
  const status = Number(err.status || err.statusCode || 0);
  if (status >= 400 && status < 500) return res.status(status).json({ error: status === 413 ? "Dữ liệu gửi lên quá lớn." : "Yêu cầu không hợp lệ." });
  if (err.message === "Định dạng tệp chưa được hỗ trợ.") return res.status(400).json({ error: err.message });
  console.error("Unhandled request error:", err.message);
  res.status(500).json({ error: "Lỗi máy chủ. Vui lòng thử lại sau." });
});
app.use("/api", (req, res) => res.status(404).json({ error: "API endpoint không tồn tại." }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.listen(PORT, () => console.log(`TREXHUB Dashboard listening on ${PORT}`));
