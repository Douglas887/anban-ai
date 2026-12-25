// Local HTTPS front end for the unchanged backend listening on 127.0.0.1:18301.
const https = require('node:https')
const http = require('node:http')
const fs = require('node:fs')
const config = {
    cert: fs.readFileSync('tls/res/raw/anban_local.crt'),
    key: fs.readFileSync('tls/localhost.key')
}
https.createServer(config, (request, response) => {
    const target = http.request({
        hostname: '127.0.0.1', port: 18301, path: request.url,
        headers: request.headers, method: request.method
    }, upstream => {
        response.writeHead(upstream.statusCode, upstream.headers)
        upstream.pipe(response)
    })
    target.on('error', () => {
        if (!response.headersSent) response.writeHead(502)
        response.end()
    })
    response.on('close', () => target.destroy())
    request.pipe(target)
}).listen(18443, '127.0.0.1')
