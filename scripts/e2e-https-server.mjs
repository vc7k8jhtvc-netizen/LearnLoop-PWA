import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
}

function derLength(len) {
  if (len < 128) return Buffer.from([len])
  const bytes = []
  let v = len
  while (v > 0) {
    bytes.unshift(v & 0xff)
    v >>>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
}

function derSeq(items) {
  return derTlv(0x30, Buffer.concat(items))
}

function derSet(items) {
  return derTlv(0x31, Buffer.concat(items))
}

function derInt(bufOrNum) {
  let buf = typeof bufOrNum === 'number' ? Buffer.from([bufOrNum]) : bufOrNum
  if (buf.length === 0) buf = Buffer.from([0])
  if ((buf[0] & 0x80) !== 0) {
    buf = Buffer.concat([Buffer.from([0]), buf])
  }
  return derTlv(0x02, buf)
}

function derOid(oid) {
  const parts = oid.split('.').map(Number)
  const out = [parts[0] * 40 + parts[1]]
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i]
    const stack = [val & 0x7f]
    val >>>= 7
    while (val > 0) {
      stack.unshift((val & 0x7f) | 0x80)
      val >>>= 7
    }
    out.push(...stack)
  }
  return derTlv(0x06, Buffer.from(out))
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0')
  const yy = String(date.getUTCFullYear()).slice(-2)
  const str =
    yy +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z'
  return derTlv(0x17, Buffer.from(str, 'ascii'))
}

function generateSelfSignedCert() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })

  const serial = crypto.randomBytes(16)
  serial[0] &= 0x7f
  if (serial[0] === 0) serial[0] = 1

  const sigAlg = derSeq([derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00])])
  const commonName = derSeq([derSet([derSeq([derOid('2.5.4.3'), derTlv(0x0c, Buffer.from('127.0.0.1', 'utf8'))])])])

  const now = Date.now()
  const validity = derSeq([
    derUtcTime(new Date(now - 24 * 3600 * 1000)),
    derUtcTime(new Date(now + 365 * 24 * 3600 * 1000)),
  ])

  const basicConstraints = derSeq([derOid('2.5.29.19'), derTlv(0x01, Buffer.from([0xff])), derTlv(0x04, derSeq([]))])
  const keyUsage = derSeq([
    derOid('2.5.29.15'),
    derTlv(0x01, Buffer.from([0xff])),
    derTlv(0x04, derTlv(0x03, Buffer.from([0x05, 0xa0]))),
  ])
  const extKeyUsage = derSeq([derOid('2.5.29.37'), derTlv(0x04, derSeq([derOid('1.3.6.1.5.5.7.3.1')]))])
  const san = derSeq([
    derOid('2.5.29.17'),
    derTlv(0x04, derSeq([derTlv(0x87, Buffer.from([127, 0, 0, 1])), derTlv(0x82, Buffer.from('localhost', 'ascii'))])),
  ])

  const tbs = derSeq([
    derTlv(0xa0, derInt(2)),
    derInt(serial),
    sigAlg,
    commonName,
    validity,
    commonName,
    publicKey,
    derTlv(0xa3, derSeq([basicConstraints, keyUsage, extKeyUsage, san])),
  ])

  const signature = crypto.sign('sha256', tbs, privateKey)
  const certDer = derSeq([tbs, sigAlg, derTlv(0x03, Buffer.concat([Buffer.from([0]), signature]))])
  const b64 = certDer.toString('base64').replace(/(.{64})/g, '$1\n')
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64.trimEnd()}\n-----END CERTIFICATE-----\n`

  return { key: privateKey, cert: certPem }
}

/** Normalize a mount path (e.g. "/app", "app/", "/", "") into "/" or "/app/". */
export function normalizeBasePath(basePath) {
  if (basePath == null) return '/'
  const trimmed = String(basePath).replace(/^\/+|\/+$/g, '')
  return trimmed === '' ? '/' : `/${trimmed}/`
}

export async function createHttpsStaticServer(options) {
  let activeRootDir = path.resolve(options.rootDir)
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 0
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Invalid port: ${String(options.port)} (expected integer 0..65535)`)
  }
  const normalizedBasePath = normalizeBasePath(options.basePath)
  const resolveDir = options.resolveDir
  const { key, cert } = generateSelfSignedCert()

  let requestsByPath = {}

  const server = https.createServer({ key, cert }, async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', `https://${host}`)
      let pathname
      try {
        pathname = decodeURIComponent(reqUrl.pathname)
      } catch (err) {
        if (err instanceof URIError) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Bad Request')
          return
        }
        throw err
      }

      if (req.method === 'GET' && pathname === '/__e2e_metrics__') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(JSON.stringify({ requestsByPath }))
        return
      }

      if (req.method === 'POST' && pathname === '/__e2e_metrics__/reset') {
        requestsByPath = {}
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(JSON.stringify({ ok: true }))
        return
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Method Not Allowed')
        return
      }

      if (normalizedBasePath !== '/') {
        const bareBase = normalizedBasePath.slice(0, -1)
        if (pathname === bareBase) {
          res.writeHead(301, { Location: normalizedBasePath })
          res.end()
          return
        }
        if (!pathname.startsWith(normalizedBasePath)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Not Found')
          return
        }
      }

      requestsByPath[pathname] = (requestsByPath[pathname] ?? 0) + 1

      const rootDir = path.resolve(resolveDir ? resolveDir() : activeRootDir)
      const strippedPath =
        normalizedBasePath !== '/' ? pathname.slice(normalizedBasePath.length) : pathname.replace(/^\/+/, '')
      const rel = strippedPath === '' ? 'index.html' : strippedPath
      let targetPath = path.resolve(rootDir, rel)
      if (!targetPath.startsWith(rootDir + path.sep) && targetPath !== rootDir) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }

      let stat = await fs.stat(targetPath).catch(() => null)
      if (stat?.isDirectory()) {
        targetPath = path.join(targetPath, 'index.html')
        stat = await fs.stat(targetPath).catch(() => null)
      }
      if (!stat || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }

      const [realRoot, realTarget] = await Promise.all([fs.realpath(rootDir), fs.realpath(targetPath)])
      if (!realTarget.startsWith(realRoot + path.sep) && realTarget !== realRoot) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }

      const ext = path.extname(realTarget).toLowerCase()
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream'
      const body = await fs.readFile(realTarget)
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'no-cache',
      })
      if (req.method === 'HEAD') {
        res.end()
      } else {
        res.end(body)
      }
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Internal Server Error')
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr ? addr.port : port

  return {
    server,
    port: actualPort,
    url:
      normalizedBasePath === '/'
        ? `https://${host}:${actualPort}`
        : `https://${host}:${actualPort}${normalizedBasePath}`,
    resetMetrics() {
      requestsByPath = {}
    },
    getMetrics() {
      return { requestsByPath: { ...requestsByPath } }
    },
    setRootDir(nextDir) {
      activeRootDir = path.resolve(nextDir)
    },
    async close() {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections()
      }
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

function parseCliArgs(argv) {
  let port = 4173
  let dir = 'dist'
  let host = '127.0.0.1'
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) {
      const rawPort = argv[++i]
      port = Number(rawPort)
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new RangeError(`Invalid --port value: ${rawPort} (expected integer 0..65535)`)
      }
    } else if (argv[i] === '--dir' && argv[i + 1]) {
      dir = argv[++i]
    } else if (argv[i] === '--host' && argv[i + 1]) {
      host = argv[++i]
    }
  }
  return { port, dir, host }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMain) {
  const { port, dir, host } = parseCliArgs(process.argv.slice(2))
  const instance = await createHttpsStaticServer({ rootDir: dir, host, port })
  console.log(`E2E HTTPS server listening at ${instance.url} (root=${path.resolve(dir)})`)
  const shutdown = () => {
    void instance.close().then(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
