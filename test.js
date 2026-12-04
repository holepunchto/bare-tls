const test = require('brittle')
const { once } = require('bare-events')
const { Duplex } = require('bare-stream')
const fs = require('bare-fs')
const Thread = require('bare-thread')
const tls = require('.')

const cert = fs.readFileSync('test/fixtures/cert.crt')
const key = fs.readFileSync('test/fixtures/cert.key')

const chain = fs.readFileSync('test/fixtures/chain.crt')
const chainKey = fs.readFileSync('test/fixtures/leaf.key')
const chainCA = fs.readFileSync('test/fixtures/leaf.ca.crt')

test('basic', async (t) => {
  t.plan(4)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server
    .on('data', (data) => {
      t.alike(data, Buffer.from('ping'), 'ping')
      server.end('pong')
    })
    .on('close', () => t.pass('server closed'))

  client
    .on('data', (data) => t.alike(data, Buffer.from('pong'), 'pong'))
    .on('close', () => t.pass('client closed'))
    .end('ping')
})

test('client rejects a host that is a non-canonical IPv4 address', (t) => {
  for (const host of [
    '0127.0.0.1',
    '127.1',
    '0x7f.0.0.1',
    '2130706433',
    '127.0.0.1.',
    '256.0.0.1'
  ]) {
    const [, b] = pipe()

    t.exception.all(() => new tls.Socket(b, { ca: cert, host }), /canonical IPv4/, host)
  }
})

test('client rejects a host with a NUL', (t) => {
  for (const host of ['1.2.3.4\0.example.com', 'www.example.com\0.evil.com']) {
    const [, b] = pipe()

    t.exception.all(() => new tls.Socket(b, { ca: cert, host }), /null bytes/, host)
  }
})

test('client accepts a canonical IPv4 address or a DNS name as host', (t) => {
  for (const host of ['127.0.0.1', 'www.example.com', '1.example.com']) {
    const [a, b] = pipe()

    t.execution(() => new tls.Socket(b, { ca: cert, host }).destroy(), host)

    a.destroy()
  }
})

test('secureConnect event', async (t) => {
  t.plan(4)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server
    .on('secureConnect', () => t.pass('server handshake'))
    .on('close', () => t.pass('server closed'))
    .end()

  client
    .on('secureConnect', () => t.pass('client handshake'))
    .on('close', () => t.pass('client closed'))
    .end()
})

test('destroy server socket on connect', async (t) => {
  t.plan(4)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server
    .on('secureConnect', () => {
      t.pass('server handshake')
      a.destroy(new Error('abort'))
    })
    .on('error', () => t.pass('server errored'))
    .on('close', () => t.pass('server closed'))
    .end()

  client.on('secureConnect', () => t.pass('client handshake')).end()
})

test('destroy client socket on connect', async (t) => {
  t.plan(3)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server.end()

  client
    .on('secureConnect', () => {
      t.pass('client handshake')
      b.destroy(new Error('abort'))
    })
    .on('error', () => t.pass('client errored'))
    .on('close', () => t.pass('client closed'))
    .end()
})

test('destroy client on data', async (t) => {
  t.plan(3)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server.write('First')

  client
    .on('secureConnect', () => {
      t.pass('client handshake')
    })
    .on('data', () => {
      client.destroy(new Error('abort'))
      server.write('Second')
    })
    .on('error', () => t.pass('client errored'))
    .on('close', () => t.pass('client closed'))
})

test('net server + client', async (t) => {
  t.plan(5)

  const server = tls.createServer(
    {
      cert,
      key
    },
    (socket) => {
      socket
        .on('data', (data) => {
          t.alike(data, Buffer.from('ping'), 'ping')
          socket.end('pong')
        })
        .on('close', () => t.pass('server closed'))
    }
  )

  server.listen()

  await once(server, 'listening')

  const client = tls.connect({ ...server.address(), ca: cert })

  client
    .on('data', (data) => t.alike(data, Buffer.from('pong'), 'pong'))
    .on('close', () => {
      t.pass('client closed')
      server.close(() => {
        t.pass('server stopped')
      })
    })
    .end('ping')
})

test('net client emits connect at TCP connect and secureConnect after the TLS handshake', async (t) => {
  t.plan(2)

  const server = tls.createServer({ cert, key }, (socket) => socket.end())

  server.listen()

  await once(server, 'listening')

  const events = []

  const client = tls.connect({ ...server.address(), ca: cert }, () => events.push('callback'))

  client
    .on('connect', () => events.push('connect'))
    .on('secureConnect', () => events.push('secureConnect'))
    .on('close', () => {
      t.alike(events, ['connect', 'callback', 'secureConnect'])
      server.close(() => t.pass('server stopped'))
    })
    .resume()
    .end()
})

test('net server emits connection at TCP accept and secureConnection after the TLS handshake', async (t) => {
  t.plan(3)

  const events = []

  const server = tls.createServer({ cert, key }, (socket) => {
    events.push('callback')
    socket.end()
  })

  server
    .on('connection', (socket) => {
      events.push('connection')
      t.absent(socket.encrypted, 'connection gets the TCP socket')
    })
    .on('secureConnection', () => events.push('secureConnection'))

  server.listen()

  await once(server, 'listening')

  tls
    .connect({ ...server.address(), ca: cert })
    .on('close', () => {
      t.alike(events, ['connection', 'callback', 'secureConnection'])
      server.close(() => t.pass('server stopped'))
    })
    .resume()
    .end()
})

test('net server emits tlsClientError when the TLS handshake fails', async (t) => {
  t.plan(3)

  const server = tls.createServer({ cert, key }, () => t.fail('secure connection'))

  server.on('tlsClientError', (err, socket) => {
    t.ok(err, 'handshake failed')
    t.ok(socket.encrypted, 'tlsClientError gets the TLS socket')
  })

  server.listen()

  await once(server, 'listening')

  tls
    .connect(server.address())
    .on('error', () => {})
    .on('close', () => server.close(() => t.pass('server stopped')))
})

test('net client forwards setTimeout, setKeepAlive and setNoDelay', async (t) => {
  t.plan(5)

  const server = tls.createServer({ cert, key }, () => {})

  server.listen()

  await once(server, 'listening')

  const client = tls.connect({ ...server.address(), ca: cert })

  t.is(client.setKeepAlive(true, 1000), client, 'setKeepAlive returns the socket')
  t.is(client.setNoDelay(true), client, 'setNoDelay returns the socket')
  t.is(
    client.setTimeout(50, () => {
      t.pass('timeout callback')
      client.destroy()
    }),
    client,
    'setTimeout returns the socket'
  )

  client.on('error', () => {}).on('close', () => server.close(() => t.pass('server stopped')))
})

test('finishing waits for the socket underneath to flush', async (t) => {
  t.plan(3)

  const server = tls.createServer({ cert, key }, (socket) => {
    socket
      // Whoever is closing the connection takes finishing as their cue to
      // destroy the socket, so the tail of the message must already be on its
      // way out by the time it fires.
      .on('finish', () => {
        t.pass('server finished')

        socket.destroy()
      })
      .end('pong')
  })

  server.listen()

  await once(server, 'listening')

  const client = tls.connect({ ...server.address(), ca: cert })

  const chunks = []

  client
    .on('data', (data) => chunks.push(data))
    .on('close', () => {
      t.alike(Buffer.concat(chunks), Buffer.from('pong'), 'whole message received')

      server.close(() => t.pass('server stopped'))
    })
    .end()
})

test('net connect to example.com', async (t) => {
  t.plan(2)

  const client = tls.connect({ port: 443, host: 'example.com' })

  client
    .on('secureConnect', () => {
      t.pass('handshake succeeded')
      client.end()
    })
    .on('close', () => t.pass('client closed'))
})

test('underlying socket error before handshake', async (t) => {
  t.plan(2)

  const [a, b] = pipe()

  const client = new tls.Socket(b, { host: 'www.example.com' })

  client
    .on('error', (err) => t.is(err.message, 'connection failed'))
    .on('close', () => t.pass('client closed'))

  b.destroy(new Error('connection failed'))
})

test('underlying socket error before handshake, server', async (t) => {
  t.plan(2)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  server
    .on('error', (err) => t.is(err.message, 'connection failed'))
    .on('close', () => t.pass('server closed'))

  a.destroy(new Error('connection failed'))
})

test('underlying socket ending before handshake, server', async (t) => {
  t.plan(2)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  server
    .on('error', (err) => t.is(err.code, 'ECONNRESET'))
    .on('close', () => t.pass('server closed'))

  b.end()
})

test('alpn negotiation - h2', async (t) => {
  t.plan(6)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key,
    alpnProtocols: ['h2', 'http/1.1']
  })

  const client = new tls.Socket(b, {
    alpnProtocols: ['h2', 'http/1.1'],
    ca: cert,
    host: 'www.example.com'
  })

  server
    .on('secureConnect', () => {
      t.pass('server handshake')
      t.is(server.alpnProtocol, 'h2', 'server negotiated h2')
    })
    .on('close', () => t.pass('server closed'))
    .end()

  client
    .on('secureConnect', () => {
      t.pass('client handshake')
      t.is(client.alpnProtocol, 'h2', 'client negotiated h2')
    })
    .on('close', () => t.pass('client closed'))
    .end()
})

test('alpn negotiation - fallback to http/1.1', async (t) => {
  t.plan(6)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key,
    alpnProtocols: ['http/1.1']
  })

  const client = new tls.Socket(b, {
    alpnProtocols: ['h2', 'http/1.1'],
    ca: cert,
    host: 'www.example.com'
  })

  server
    .on('secureConnect', () => {
      t.pass('server handshake')
      t.is(server.alpnProtocol, 'http/1.1', 'server negotiated http/1.1')
    })
    .on('close', () => t.pass('server closed'))
    .end()

  client
    .on('secureConnect', () => {
      t.pass('client handshake')
      t.is(client.alpnProtocol, 'http/1.1', 'client negotiated http/1.1')
    })
    .on('close', () => t.pass('client closed'))
    .end()
})

test('alpn negotiation - no alpn configured', async (t) => {
  t.plan(6)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server
    .on('secureConnect', () => {
      t.pass('server handshake')
      t.is(server.alpnProtocol, null, 'server alpnProtocol is null')
    })
    .on('close', () => t.pass('server closed'))
    .end()

  client
    .on('secureConnect', () => {
      t.pass('client handshake')
      t.is(client.alpnProtocol, null, 'client alpnProtocol is null')
    })
    .on('close', () => t.pass('client closed'))
    .end()
})

test('alpn negotiation - no overlap', async (t) => {
  t.plan(4)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key,
    alpnProtocols: ['http/1.1']
  })

  const client = new tls.Socket(b, {
    alpnProtocols: ['h2'],
    ca: cert,
    host: 'www.example.com'
  })

  server
    .on('error', () => t.pass('server errored on no overlap'))
    .on('close', () => t.pass('server closed'))
    .end()

  client
    .on('error', () => t.pass('client errored on no overlap'))
    .on('close', () => t.pass('client closed'))
    .end()
})

test('alpn negotiation - client only', async (t) => {
  t.plan(6)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, {
    alpnProtocols: ['h2', 'http/1.1'],
    ca: cert,
    host: 'www.example.com'
  })

  server
    .on('secureConnect', () => {
      t.pass('server handshake')
      t.is(server.alpnProtocol, null, 'server alpnProtocol is null')
    })
    .on('close', () => t.pass('server closed'))
    .end()

  client
    .on('secureConnect', () => {
      t.pass('client handshake')
      t.is(client.alpnProtocol, null, 'client alpnProtocol is null')
    })
    .on('close', () => t.pass('client closed'))
    .end()
})

test('alpn negotiation - server only', async (t) => {
  t.plan(6)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key,
    alpnProtocols: ['h2', 'http/1.1']
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server
    .on('secureConnect', () => {
      t.pass('server handshake')
      t.is(server.alpnProtocol, null, 'server alpnProtocol is null')
    })
    .on('close', () => t.pass('server closed'))
    .end()

  client
    .on('secureConnect', () => {
      t.pass('client handshake')
      t.is(client.alpnProtocol, null, 'client alpnProtocol is null')
    })
    .on('close', () => t.pass('client closed'))
    .end()
})

test('alpnProtocol getter returns null after destroy', async (t) => {
  t.plan(1)

  const [, b] = pipe()

  const client = new tls.Socket(b, {
    alpnProtocols: ['h2'],
    ca: cert,
    host: 'www.example.com'
  })

  client.on('close', () => {
    t.is(client.alpnProtocol, null, 'alpnProtocol is null after destroy')
  })

  client.destroy()
})

test('destroying tls socket destroys underlying socket', async (t) => {
  t.plan(2)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  b.on('close', () => t.pass('underlying socket closed'))

  client.on('secureConnect', () => client.destroy()).on('close', () => t.pass('client closed'))

  server.end()
})

test('destroying tls socket waits for underlying socket to close', async (t) => {
  t.plan(2)

  const a = new Duplex({
    write(data, encoding, cb) {
      b.push(data)
      cb(null)
    }
  })

  const b = new Duplex({
    write(data, encoding, cb) {
      a.push(data)
      cb(null)
    },
    destroy(err, cb) {
      setTimeout(cb, 50, err)
    }
  })

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  b.on('close', () => {
    t.pass('underlying socket closed')
  })

  client
    .on('secureConnect', () => client.destroy())
    .on('close', () => {
      t.pass('client closed')
    })

  server.end()
})

test('tls socket forwards errors from underlying socket during destroy', async (t) => {
  t.plan(2)

  const a = new Duplex({
    write(data, encoding, cb) {
      b.push(data)
      cb(null)
    },
    final(cb) {
      b.push(null)
      cb(null)
    }
  })

  const b = new Duplex({
    write(data, encoding, cb) {
      a.push(data)
      cb(null)
    },
    final(cb) {
      a.push(null)
      cb(null)
    },
    destroy(err, cb) {
      setTimeout(cb, 10, new Error('boom'))
    }
  })

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  client
    .on('error', (err) => t.is(err.message, 'boom', 'underlying error forwarded'))
    .on('close', () => t.pass('client closed'))
    .end()

  server.end()
})

test('certificate chain', async (t) => {
  t.plan(4)

  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert: chain,
    key: chainKey
  })

  const client = new tls.Socket(b, { ca: chainCA, host: 'www.example.com' })

  server
    .on('data', (data) => {
      t.alike(data, Buffer.from('ping'), 'ping')
      server.end('pong')
    })
    .on('close', () => t.pass('server closed'))

  client
    .on('data', (data) => t.alike(data, Buffer.from('pong'), 'pong'))
    .on('close', () => t.pass('client closed'))
    .end('ping')
})

test('invalid key should not crash the process', async (t) => {
  t.plan(1)

  const [a, b] = pipe()

  const socket = new tls.Socket(a, {
    isServer: true,
    cert,
    key: Buffer.from('not a valid PEM key')
  })

  socket.on('error', (err) => {
    t.pass(err.message)
  })

  a.destroy()
  b.destroy()
})

test('invalid cert should not crash the process', async (t) => {
  t.plan(1)

  const [a, b] = pipe()

  const socket = new tls.Socket(a, {
    isServer: true,
    cert: Buffer.from('not a valid PEM cert'),
    key
  })

  socket.on('error', (err) => {
    t.pass(err.message)
  })

  a.destroy()
  b.destroy()
})

test('backpressure reaches the underlying socket', async (t) => {
  const [a, b] = pipe()

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  const chunk = Buffer.alloc(65536)
  for (let i = 0; i < chunk.byteLength; i++) chunk[i] = i % 251

  const chunks = 64

  await once(client, 'secureConnect')

  for (let i = 0; i < chunks; i++) client.write(chunk)
  client.end()

  await new Promise((resolve) => setTimeout(resolve, 100))

  t.ok(Duplex.isPaused(a), 'underlying socket paused')

  const received = []
  server.on('data', (data) => received.push(data))
  await once(server, 'end')

  t.alike(Buffer.concat(received), Buffer.concat(new Array(chunks).fill(chunk)))
})

test('destroy server socket on connect with application data in the same read', (t) => {
  t.plan(2)

  const [a, b] = pipe({ batch: true })

  const server = new tls.Socket(a, {
    isServer: true,
    cert,
    key
  })

  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server
    .on('secureConnect', () => {
      t.pass('server handshake')
      server.destroy()
    })
    .on('close', () => t.pass('server closed'))

  client.on('error', () => {}).on('secureConnect', () => client.write('hello'))
})

test('a thread exits with sockets left open', (t) => {
  const thread = new Thread(require.resolve('./test/threads/open-sockets'))

  thread.join()

  t.ok(thread.joined)
})

function pipe(opts = {}) {
  const { batch = false } = opts

  const a = new Duplex({
    write(data, encoding, cb) {
      send(b, data)
      cb(null)
    },
    final(cb) {
      send(b, null)
      cb(null)
    }
  })

  const b = new Duplex({
    write(data, encoding, cb) {
      send(a, data)
      cb(null)
    },
    final(cb) {
      send(a, null)
      cb(null)
    }
  })

  const pending = new Map()

  function send(stream, data) {
    if (batch === false) return stream.push(data)

    let queue = pending.get(stream)

    if (queue === undefined) {
      queue = []
      pending.set(stream, queue)

      setTimeout(() => {
        pending.delete(stream)

        const chunks = queue.filter((chunk) => chunk !== null)
        if (chunks.length > 0) stream.push(Buffer.concat(chunks))
        if (queue.includes(null)) stream.push(null)
      }, 10)
    }

    queue.push(data)
  }

  return [a, b]
}

test('key exchange groups: X25519MLKEM768 is agreed by default, and both sides report it', (t) => {
  t.plan(2)

  const [a, b] = pipe()

  const server = new tls.Socket(a, { isServer: true, cert, key })
  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  server.once('data', () => {
    t.is(server.negotiatedGroup, 'X25519MLKEM768', 'server')
    server.end('pong')
  })

  client.on('data', () => t.is(client.negotiatedGroup, 'X25519MLKEM768', 'client')).end('ping')
})

test('key exchange groups: the ClientHello offers X25519MLKEM768 first, then X25519, P-256, P-384', (t) => {
  t.plan(1)

  const [a, b] = pipe()
  const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

  a.once('data', (hello) => {
    t.alike(groups(hello), [0x11ec, 0x001d, 0x0017, 0x0018])
    client.destroy()
  })
  client.on('error', () => {})
  client.write('ping')
})

function groups(hello) {
  // Record header (5), handshake header (4), legacy_version (2), random (32)
  let p = 5 + 4 + 2 + 32
  // Skip legacy_session_id, cipher_suites and legacy_compression_methods
  p += 1 + hello[p]
  p += 2 + hello.readUInt16BE(p)
  p += 1 + hello[p]
  const end = p + 2 + hello.readUInt16BE(p)
  p += 2
  while (p < end) {
    const type = hello.readUInt16BE(p)
    const len = hello.readUInt16BE(p + 2)
    // supported_groups
    if (type === 10) {
      const out = []
      for (let i = 0; i < hello.readUInt16BE(p + 4); i += 2) out.push(hello.readUInt16BE(p + 6 + i))
      return out
    }
    p += 4 + len
  }
}
