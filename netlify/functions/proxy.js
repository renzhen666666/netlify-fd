// 映射表
const domain_mappings = {
  'cdn-nf.etan.fun': {
    origin: 'imgbed-cfpages.etan.fun',
    https: true,
    cache: true,
    cacheTtl: 86400 // 1天
  },
  'proxy.etan.fun': {
    origin: 'all-cdn-in-one-imaging.pages.dev',
    https: true
  }
}

exports.handler = async (event, context) => {
  const request = event
  const rawUrl = request.rawUrl || request.path
  const url = new URL(rawUrl, `https://${request.headers.host || 'localhost'}`)
  const current_host = url.host

  if (request.headers['x-forwarded-proto'] === 'http') {
    return {
      statusCode: 301,
      headers: {
        Location: `https://${current_host}${url.pathname}${url.search}`
      },
      body: ''
    }
  }

  const host_config = getProxyPrefix(current_host)
  if (!host_config) {
    return {
      statusCode: 404,
      body: 'Proxy prefix not matched'
    }
  }

  let target_host = host_config.origin

  if (!target_host) {
    return {
      statusCode: 404,
      body: 'No matching target host for prefix'
    }
  }

  const new_url = new URL(url.pathname + url.search, `${host_config.https ? 'https' : 'http'}://${target_host}`)

  const new_headers = new Headers()
  
  const skipHeaders = ['host', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade']
  for (const [key, value] of Object.entries(request.headers)) {
    if (!skipHeaders.includes(key.toLowerCase())) {
      new_headers.set(key, value)
    }
  }

  new_headers.set('Host', host_config.host || target_host)
  new_headers.set('Referer', new_url.href)
  new_headers.set('X-Forwarded-Host', current_host)

  // 根据 ip_from 配置决定是否添加客户端 IP 信息（默认为 true）
  const shouldIncludeIP = host_config.ip_from !== undefined ? host_config.ip_from : true
  if (shouldIncludeIP) {
    const clientIP = request.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
                     request.headers['x-real-ip'] ||
                     request.headers['client-ip']
    if (clientIP) {
      new_headers.set('X-Forwarded-For', clientIP)
      new_headers.set('X-Real-IP', clientIP)
    }
  } else {
    new_headers.delete('X-Forwarded-For')
    new_headers.delete('X-Real-IP')
    new_headers.delete('X-Forwarded-Host')
  }

  try {
    const fetchOptions = {
      method: request.httpMethod,
      headers: Object.fromEntries(new_headers),
      redirect: 'manual'
    }

    if (request.body && !['GET', 'HEAD'].includes(request.httpMethod)) {
      fetchOptions.body = request.isBase64Encoded 
        ? Buffer.from(request.body, 'base64')
        : request.body
    }

    const response = await fetch(new_url.href, fetchOptions)

    const response_headers = {}
    for (const [key, value] of response.headers.entries()) {
      response_headers[key] = value
    }

    response_headers['access-control-allow-origin'] = '*'
    response_headers['access-control-allow-credentials'] = 'true'
    
    delete response_headers['content-security-policy']
    delete response_headers['content-security-policy-report-only']

    const isCacheable = host_config.cache && 
                       request.httpMethod === 'GET' && 
                       !request.headers['authorization'] && 
                       !request.headers['cookie']

    if (isCacheable) {
      const cacheTtl = host_config.cacheTtl || 3600
      response_headers['Cache-Control'] = `public, max-age=${cacheTtl}`
      response_headers['X-Cache-Status'] = 'MISS'
      response_headers['X-Cache-TTL'] = cacheTtl.toString()
      
      // 设置 Netlify Edge Cache
      response_headers['Netlify-Cache-Tag'] = current_host
      response_headers['Netlify-CDN-Cache-Control'] = `public, max-age=${cacheTtl}`
    }
    const responseBody = await response.text()

    return {
      statusCode: response.status,
      headers: response_headers,
      body: responseBody
    }
  } catch (err) {
    return {
      statusCode: 502,
      body: `Proxy Error: ${err.message}`
    }
  }
}

function getProxyPrefix(hostname) {
  for (const [prefix, config] of Object.entries(domain_mappings)) {
    if (hostname == prefix) {
      return config
    } else if (prefix.endsWith('.') && hostname.startsWith(prefix)) {
      return config
    }
  }
  return null
}
