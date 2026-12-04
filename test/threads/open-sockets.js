const { Duplex } = require('bare-stream')
const fs = require('bare-fs')
const tls = require('../..')

const cert = fs.readFileSync('test/fixtures/cert.crt')
const key = fs.readFileSync('test/fixtures/cert.key')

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
  }
})

const server = new tls.Socket(a, { isServer: true, cert, key })
const client = new tls.Socket(b, { ca: cert, host: 'www.example.com' })

client.on('secureConnect', () => client.write('ping'))
server.on('data', () => {})
