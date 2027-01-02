// Local HTTPS front end for the backend on 127.0.0.1:18301.
const https = require('node:https')
const http = require('node:http')
const fs = require('node:fs')

function oneHop(headers) {
    const copy = {...headers}
    const tokens = (headers.connection || '').toLowerCase().split(',')
    for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'proxy-connection',
        'upgrade', 'te', 'trailer', 'proxy-authenticate', 'proxy-authorization', ...tokens]) {
        delete copy[name.trim()]
    }
    // This debug proxy crosses USB port forwarding. Retire the socket after the
    // response, never during a stream. Never retry a possibly committed write.
    copy.connection = 'close'
    return copy
}

function forward(port) {
    return (request, response) => {
        const target = http.request({
            hostname: '127.0.0.1', port, path: request.url, agent: false,
            headers: oneHop(request.headers), method: request.method
        }, upstream => {
            response.writeHead(upstream.statusCode, oneHop(upstream.headers))
            upstream.on('error', () => response.destroy())
            upstream.pipe(response)
        })
        target.on('error', () => {
            if (response.headersSent) return response.destroy()
            response.writeHead(502, {Connection: 'close'})
            response.end()
        })
        response.on('close', () => target.destroy())
        request.on('error', () => target.destroy())
        request.pipe(target)
    }
}

module.exports = {forward}
if (require.main === module) {
    const config = {
        cert: fs.readFileSync('tls/res/raw/anban_local.crt'),
        key: fs.readFileSync('tls/localhost.key')
    }
    https.createServer(config, forward(18301)).listen(18443, '127.0.0.1')
}
