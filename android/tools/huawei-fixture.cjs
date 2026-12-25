// Run from a disposable, compiled backend checkout. No HTTP requests to Huawei.
// Uses the same provider and empty-page driver seams as test/integration/huawei.integration.test.ts.
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const load = createRequire(resolve('package.json'))
const env = load('dotenv').parse(readFileSync('.env'))
const db = new URL(env.DATABASE_URL)
const queue = new URL(env.REDIS_URL)
if (db.hostname !== '127.0.0.1' || !/^\/anban_test_[a-f0-9]+$/.test(db.pathname)
    || queue.hostname !== '127.0.0.1' || env.HUAWEI_ENABLED !== 'false') {
    throw Error('Use a disposable local anban_test_* database and an isolated Redis instance')
}
process.env.DATABASE_URL = env.DATABASE_URL
queue.pathname = '/1'
load('reflect-metadata')
const { NestFactory } = load('@nestjs/core')
const { Infrastructure } = load('./dist/infra')
const { AuthService } = load('./dist/auth/service')
const { MysqlStore } = load('./dist/database/store')
const { ApiError } = load('./dist/auth/store')
const { HuaweiService } = load('./dist/huawei/service')
const { HuaweiOAuth } = load('./dist/huawei/provider')
const { HealthService } = load('./dist/health/service')
const { createModule, configure } = load('./dist/app')
const cert = readFileSync('tls/res/raw/anban_local.crt')
const key = readFileSync('tls/localhost.key')
const endpoint = 'https://localhost:18444/api/v1/huawei/callback'
const scopes = ['step','sleep','heartrate'].map(s => 'https://www.huawei.com/healthkit/'+s+'.read')
const secret = () => randomBytes(32).toString('base64')
async function main() {
    const infra = new Infrastructure(queue.href)
    await infra.ready()
    const auth = new AuthService(new MysqlStore(infra.db),secret())
    const health = new HealthService(infra.db, auth)
    const provider = new HuaweiOAuth({
        enabled:true,clientId:'isolated-android',clientSecret:secret(),redirectUri:endpoint,
        scopes,encryptionKey:secret(),keyRef:'isolated'
    }, async () => new Response(JSON.stringify({
        access_token:secret(),refresh_token:secret(),expires_in:3600,
        token_type:'Bearer',scope:scopes.join(' ')
    })))
    const authorize = provider.authorizeUrl.bind(provider)
    provider.authorizeUrl = state => {
        // Simulate the provider's redirect on this isolated test port only.
        setTimeout(() => {
            const url = new URL(endpoint)
            url.searchParams.set('state',state)
            url.searchParams.set('code',secret())
            require('node:https').get(url,{ca:cert,family:4},res=>{
                console.log('Synthetic callback',res.statusCode)
                res.resume()
            }).on('error',()=>console.error('Synthetic callback failed'))
        },350)
        return authorize(state)
    }
    const driver = {
        requiredScopes:{steps:scopes[0],sleep_duration:scopes[1],heart_rate:scopes[2]},
        async read(input) {
            await delay(450)
            if(input.metric==='heart_rate') throw new ApiError(503,12002,'Synthetic outage')
            return {coveredFrom:input.from,coveredTo:input.to}
        },
        async persist(){return {received:0,applied:0}}
    }
    const service = new HuaweiService(infra.db,auth,infra.redis,provider,driver,
        (tx,input)=>health.purgeImported(tx,input))
    const app = await NestFactory.create(createModule(auth,undefined,service,health),
        {logger:false,httpsOptions:{key,cert}})
    configure(app)
    app.use((req,res,next)=>{
        res.on('finish',()=>console.log(req.method,req.path.replace(/[a-f0-9-]{32,}/ig,'{id}'),res.statusCode))
        next()
    })
    await app.listen(18444,'127.0.0.1')
    console.log('Local test upstream with empty pages only')
}
main().catch(e=>{console.error('Fixture startup failed',e.name);process.exit(1)})
