import http from 'node:http'
import type {AddressInfo} from 'node:net'
import {crc32, deflateSync} from 'node:zlib'

/** A solid 16×16 PNG in this colour. */
export function solidPng([r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(16, 0)
  header.writeUInt32BE(16, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // truecolour
  const row = Buffer.from([0, ...Array.from({length: 16}, () => [r, g, b]).flat()])
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({length: 16}, () => row)))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/**
 * Answers every request with a tiny page. Chrome maps all hosts to it with
 * --host-resolver-rules; Firefox uses it as an HTTP proxy. Either way
 * `http://example.com/...` becomes a real, recorded visit without network.
 *
 * `/js-redirect?…` answers with a script that replaces the location with its
 * `to` parameter (default `/landed`): a client redirect, whose first hop
 * Chrome records without the chain-end flag (hidden from `history.search`,
 * like a server redirect hop).
 *
 * `?title=…` gives any other page that title instead of its host and path;
 * `/late-title?title=…&delay=ms` sets it by script only after `delay`
 * (default 3000 ms), starting untitled. `/blink-title?title=…&every=ms`
 * keeps switching between that title and "(1) " plus it, every `every` ms
 * (default 500), like an unread count.
 *
 * `/iconic?rgb=r,g,b` is a page with a solid-colour icon (default red),
 * served from `/icon.png?rgb=…`; other pages have none. `&delay=ms` holds
 * the icon back that long, like a real network would.
 *
 * `/slow?title=…&delay=ms` has its title at once but an image held back
 * `delay` (default 15000 ms), so the tab stays loading that long;
 * `&later=…&at=ms` changes the title to `later` after `at` ms meanwhile,
 * and `&then=…&thenAt=ms` to `then` after `thenAt` ms.
 *
 * `/stall?title=…&delay=ms` sends nothing for `delay` (default 15000 ms).
 * `/framed?title=…&src=…&after=ms` adds an iframe of `src` (default
 * `/stall`) `after` ms once loaded.
 */
export async function startTestServer(): Promise<{port: number; close: () => Promise<void>}> {
  const server = http.createServer((req, res) => {
    // Chrome sends an absolute URL when the server doubles as its proxy.
    const url = new URL(req.url ?? '/', 'http://x')
    const rgb = (url.searchParams.get('rgb') ?? '255,0,0').split(',').map(Number) as [number, number, number]
    if (url.pathname === '/icon.png') {
      setTimeout(() => {
        res.writeHead(200, {'content-type': 'image/png'})
        res.end(solidPng(rgb))
      }, Number(url.searchParams.get('delay') ?? 0))
      return
    }
    if (url.pathname === '/stall') {
      const title = (url.searchParams.get('title') ?? 'stalled').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      setTimeout(() => {
        res.writeHead(200, {'content-type': 'text/html; charset=utf-8'})
        res.end(`<!doctype html><title>${title}</title><p>ok`)
      }, Number(url.searchParams.get('delay') ?? 15000))
      return
    }
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'})
    if (url.pathname === '/framed') {
      const title = (url.searchParams.get('title') ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      const src = JSON.stringify(url.searchParams.get('src') ?? '/stall').replace(/</g, '\\u003c')
      const after = Number(url.searchParams.get('after') ?? 0)
      res.end(
        `<!doctype html><title>${title}</title><p>ok<script>setTimeout(() => { const f = document.createElement('iframe'); f.src = ${src}; document.body.append(f) }, ${after})</script>`
      )
      return
    }
    if (url.pathname === '/iconic') {
      const icon = `/icon.png?${new URLSearchParams({rgb: rgb.join(','), delay: url.searchParams.get('delay') ?? '0'})}`
      res.end(`<!doctype html><title>iconic</title><link rel="icon" href="${icon}"><p>ok`)
      return
    }
    if (url.pathname === '/slow') {
      const title = (url.searchParams.get('title') ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      const image = `/icon.png?${new URLSearchParams({delay: url.searchParams.get('delay') ?? '15000'})}`
      const retitle = [
        ['later', 'at'],
        ['then', 'thenAt']
      ]
        .map(([key, at]) => {
          const title = url.searchParams.get(key!)
          if (title === null) return ''
          const text = JSON.stringify(title).replace(/</g, '\\u003c')
          return `<script>setTimeout(() => (document.title = ${text}), ${Number(url.searchParams.get(at!) ?? 0)})</script>`
        })
        .join('')
      res.end(`<!doctype html><title>${title}</title>${retitle}<p>ok<img src="${image}">`)
      return
    }
    if (url.pathname === '/js-redirect') {
      const to = JSON.stringify(url.searchParams.get('to') ?? '/landed')
      res.end(`<!doctype html><script>location.replace(${to})</script>`)
      return
    }
    if (url.pathname === '/late-title') {
      const title = JSON.stringify(url.searchParams.get('title') ?? '')
      const delay = Number(url.searchParams.get('delay') ?? 3000)
      res.end(`<!doctype html><title></title><script>setTimeout(() => (document.title = ${title}), ${delay})</script><p>ok`)
      return
    }
    if (url.pathname === '/blink-title') {
      const title = JSON.stringify(url.searchParams.get('title') ?? '')
      const every = Number(url.searchParams.get('every') ?? 500)
      res.end(
        `<!doctype html><title></title><script>let n = 0; document.title = ${title}; setInterval(() => (document.title = (++n % 2 ? '(1) ' : '') + ${title}), ${every})</script><p>ok`
      )
      return
    }
    // Host and path, whether Chrome sends the request line's target as a path or a whole URL.
    const title = url.searchParams.get('title') ?? `${req.headers.host ?? ''}${url.pathname}${url.search}`
    res.end(`<!doctype html><title>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title><p>ok`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
