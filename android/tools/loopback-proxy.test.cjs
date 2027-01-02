const {test}=require('node:test')
const assert=require('node:assert/strict')
const http=require('node:http')
const {once}=require('node:events')

test('loopback proxy isolates connections, forwards idempotency key once and strips hop headers',async t=>{
    let writes=0
    const backend=http.createServer((req,res)=>{
        writes++
        res.setHeader('Connection','keep-alive, X-Hop')
        res.setHeader('X-Hop','private')
        res.setHeader('Keep-Alive','timeout=5')
        res.end(JSON.stringify({key:req.headers['idempotency-key'],hop:req.headers['x-local'],connection:req.headers.connection}))
    })
    t.after(()=>backend.close())
    backend.listen(0,'127.0.0.1')
    await once(backend,'listening')
    const {forward}=require('./loopback-proxy.cjs')
    const proxy=http.createServer(forward(backend.address().port))
    t.after(()=>proxy.close())
    proxy.listen(0,'127.0.0.1')
    await once(proxy,'listening')
    const req=http.request({hostname:'127.0.0.1',port:proxy.address().port,method:'POST',
        headers:{Connection:'keep-alive, X-Local','X-Local':'private','Idempotency-Key':'one'}})
    req.end()
    const [res]=await once(req,'response')
    let data=''
    for await(const chunk of res)data+=chunk
    assert.deepEqual(JSON.parse(data),{key:'one',connection:'close'})
    assert.equal(res.headers.connection,'close')
    assert.equal(res.headers['keep-alive'],undefined)
    assert.equal(res.headers['x-hop'],undefined)
    assert.equal(writes,1)
})
