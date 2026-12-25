import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { runQuickCartJourney } from './authenticatedJourney.js'

export const QUICKCART_FIXTURE_TARGET = 'https://quick-cart-ad3n1x.vercel.app'
export const QUICKCART_FIXTURE_API = 'https://quickcart-api-f7x7.onrender.com'

const FIXTURE_TOKEN = 'fixture-token'
const escapeHtml = (value) => String(value || '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]))

function html(body) {
  return {
    body: Buffer.from(`<!doctype html><html><head><title>QuickCart fixture</title></head><body>${body}</body></html>`),
    contentType: 'text/html', statusCode: 200,
    headers: { 'content-type': 'text/html' },
  }
}

function authPage(api, mode) {
  const signup = mode === 'signup'
  return html(`
    <h1>${signup ? 'Create your seller account' : 'Welcome back'}</h1>
    <form id="auth-form">
      ${signup ? '<label>Full name<input id="name"></label><label>Phone number</label><select aria-label="Country calling code"><option value="+234">Nigeria +234</option></select><input aria-label="Local phone number" type="tel">' : ''}
      <label>Email address<input id="email" type="email"></label>
      <label>Password<input id="password" type="password"></label>
      ${signup ? '<label>Confirm password<input id="confirm" type="password"></label>' : ''}
      <button type="submit">${signup ? 'Create seller account' : 'Sign in'}</button>
    </form>
    <div class="error"></div>
    <div id="otp" hidden><h2>Verify your email</h2><label>Verification code<input id="otp-code"></label><button id="verify" type="button">Verify email</button></div>
    <script>
      const api = ${JSON.stringify(api)};
      const signup = ${signup};
      document.querySelector('#auth-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const payload = signup ? {
          name: document.querySelector('#name').value,
          phone: document.querySelector('[aria-label="Local phone number"]').value,
          email: document.querySelector('#email').value,
          password: document.querySelector('#password').value,
        } : { email: document.querySelector('#email').value, password: document.querySelector('#password').value };
        const response = await fetch(api + '/api/auth/' + (signup ? 'signup' : 'login'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
        if (!response.ok) { document.querySelector('.error').textContent = await response.text(); return; }
        if (signup) document.querySelector('#otp').hidden = false;
        else { localStorage.setItem('quickcart_token', 'fixture-token'); location.href = '/app/overview'; }
      });
      document.querySelector('#verify').addEventListener('click', async () => {
        const response = await fetch(api + '/api/auth/verify-otp', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: document.querySelector('#email').value, otp: document.querySelector('#otp-code').value }),
        });
        if (response.ok) { localStorage.setItem('quickcart_token', 'fixture-token'); location.href = '/app/overview'; }
      });
    </script>`)
}

function overviewPage(api) {
  return html(`
    <div id="empty" hidden><h1>Create your first store.</h1><button id="open-store">Create store</button><button id="direct-signout">Sign out</button></div>
    <div id="dashboard" hidden><h1>Dashboard</h1><div class="store-switch"><small id="store-slug"></small></div><button id="account" aria-label="Account">Account</button><div class="account-menu" hidden><button id="menu-signout">Sign out</button></div><button id="add-product">Add product</button><button id="view-store">View storefront</button></div>
    <div id="store-dialog" role="dialog" hidden><h2>Create your store</h2><form id="store-form"><label>Store name<input id="store-name"></label><label>Store URL slug<input id="store-slug-input"></label><button type="submit">Create store</button></form></div>
    <script>
      const api = ${JSON.stringify(api)};
      if (!localStorage.getItem('quickcart_token')) location.href = '/auth/login';
      const empty = document.querySelector('#empty'), dashboard = document.querySelector('#dashboard');
      const dialog = document.querySelector('#store-dialog');
      const show = () => {
        const hasStore = Boolean(localStorage.getItem('quickcart_store_id'));
        empty.hidden = hasStore; dashboard.hidden = !hasStore;
        if (hasStore) document.querySelector('#store-slug').textContent = '/' + (localStorage.getItem('quickcart_store_slug') || 'fixture-test');
      };
      show();
      document.querySelector('#open-store').addEventListener('click', () => { dialog.hidden = false; });
      document.querySelector('#account').addEventListener('click', () => { document.querySelector('.account-menu').hidden = false; });
      const signout = () => { localStorage.removeItem('quickcart_token'); localStorage.removeItem('quickcart_store_id'); location.href = '/'; };
      document.querySelector('#direct-signout').addEventListener('click', signout);
      document.querySelector('#menu-signout').addEventListener('click', signout);
      document.querySelector('#add-product').addEventListener('click', () => { location.href = '/app/products'; });
      document.querySelector('#view-store').addEventListener('click', () => { location.href = '/store/' + (localStorage.getItem('quickcart_store_slug') || 'fixture-test'); });
      document.querySelector('#store-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const response = await fetch(api + '/api/store', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' }, body: JSON.stringify({ storeName: document.querySelector('#store-name').value, slug: document.querySelector('#store-slug-input').value }) });
        if (!response.ok) return;
        const data = await response.json();
        localStorage.setItem('quickcart_store_id', data.store.id);
        localStorage.setItem('quickcart_store_slug', data.store.slug);
        dialog.hidden = true; show();
      });
    </script>`)
}

function productsPage(api) {
  return html(`
    <h1>Products</h1><button id="add-product">Add product</button><div id="product-list"></div>
    <div id="product-dialog" role="dialog" hidden><h2>Add product</h2><form id="product-form">
      <label>Product name<input id="product-name"></label><label>Price (NGN)<input id="price" type="number"></label><label>Stock<input id="stock" type="number"></label><label>Description<textarea id="description"></textarea></label><button type="submit">Save product</button>
    </form></div>
    <script>
      const api = ${JSON.stringify(api)};
      if (!localStorage.getItem('quickcart_token')) location.href = '/auth/login';
      document.querySelector('#add-product').addEventListener('click', () => { document.querySelector('#product-dialog').hidden = false; });
      document.querySelector('#product-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const payload = { name: document.querySelector('#product-name').value, price: Number(document.querySelector('#price').value), stock: Number(document.querySelector('#stock').value), description: document.querySelector('#description').value };
        const response = await fetch(api + '/api/products', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token', 'X-Store-Id': localStorage.getItem('quickcart_store_id') || '' }, body: JSON.stringify(payload) });
        if (!response.ok) return;
        const data = await response.json();
        const card = document.createElement('article'); card.textContent = data.product.name; document.querySelector('#product-list').append(card);
        document.querySelector('#product-dialog').hidden = true;
      });
    </script>`)
}

/**
 * Create an entirely in-memory QuickCart-compatible transport. It never calls
 * fetch or a real network socket; all credentials and OTP values are dummy data.
 */
export function createQuickCartFixture(options = {}) {
  const runId = randomUUID().slice(0, 8)
  const target = options.target || QUICKCART_FIXTURE_TARGET
  const api = options.api || QUICKCART_FIXTURE_API
  const credentials = options.credentials || {
    email: `tester-${runId}@example.test`,
    password: `Fixture-Test!${runId}`,
    name: 'Fixture Tester',
    phone: '+2348012345678',
  }
  const otp = String(options.otp ?? '123456')
  const state = { verified: false, signup: null, store: null, products: [] }
  const requests = []

  const json = (value, statusCode = 200) => ({
    body: Buffer.from(JSON.stringify(value)), contentType: 'application/json', statusCode,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': target,
      'access-control-allow-credentials': 'true',
    },
  })
  const preflight = () => ({
    body: Buffer.alloc(0), contentType: 'text/plain', statusCode: 204,
    headers: {
      'access-control-allow-origin': target,
      'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, x-store-id',
    },
  })
  const storefrontPage = () => html(`
    <h1>${escapeHtml(state.store?.storeName || 'Fixture Test Store')}</h1>
    <h2>${escapeHtml(state.products[0]?.name || 'Fixture Test Product')}</h2>
    <p>Public fixture storefront. No order or payment is available.</p>`)

  const fetchBuffer = async (value, _base, requestOptions = {}) => {
    let url
    try { url = new URL(value) } catch { return json({ error: 'Invalid fixture URL' }, 400) }
    const method = String(requestOptions.method || 'GET').toUpperCase()
    requests.push({ origin: url.origin, pathname: url.pathname, method })
    const headers = Object.fromEntries(Object.entries(requestOptions.headers || {}).map(([key, headerValue]) => [key.toLowerCase(), headerValue]))
    let payload = {}
    if (requestOptions.body) {
      try { payload = JSON.parse(requestOptions.body) } catch { return json({ error: 'Invalid fixture JSON' }, 400) }
    }
    const authorized = headers.authorization === `Bearer ${FIXTURE_TOKEN}`

    if (url.origin === api) {
      if (method === 'OPTIONS') return preflight()
      if (url.pathname === '/api/auth/signup' && method === 'POST') {
        state.signup = payload
        state.verified = false
        return json({ email: payload.email, requiresVerification: true }, 201)
      }
      if (url.pathname === '/api/auth/verify-otp' && method === 'POST') {
        if (payload.otp !== otp) return json({ error: 'Invalid fixture code' }, 400)
        state.verified = true
        return json({ token: FIXTURE_TOKEN, user: { name: credentials.name } })
      }
      if (url.pathname === '/api/auth/login' && method === 'POST') {
        if (!state.verified || payload.email !== credentials.email || payload.password !== credentials.password) {
          return json({ error: 'Invalid fixture credentials' }, 401)
        }
        return json({ token: FIXTURE_TOKEN, user: { name: credentials.name } })
      }
      if (url.pathname === '/api/me' && method === 'GET') {
        if (!authorized) return json({ error: 'Fixture authentication required' }, 401)
        return json({ user: { name: credentials.name }, store: state.store, stores: state.store ? [state.store] : [] })
      }
      if (url.pathname === '/api/store' && method === 'POST') {
        if (!authorized) return json({ error: 'Fixture authentication required' }, 401)
        state.store = { id: 'fixture-store', slug: payload.slug, storeName: payload.storeName }
        return json({ store: state.store }, 201)
      }
      if (url.pathname === '/api/products' && method === 'GET') {
        if (!authorized) return json({ error: 'Fixture authentication required' }, 401)
        return json({ products: state.products })
      }
      if (url.pathname === '/api/products' && method === 'POST') {
        if (!authorized || !state.store) return json({ error: 'Fixture store required' }, 401)
        const product = { id: `fixture-product-${state.products.length + 1}`, storeId: state.store.id, ...payload }
        state.products.push(product)
        return json({ product }, 201)
      }
      if (url.pathname === '/api/orders' && method === 'GET') return json({ orders: [] })
      if (url.pathname === '/api/plan' && method === 'GET') return json({ plan: 'Free' })
      if (url.pathname === '/api/discounts' && method === 'GET') return json({ discounts: [] })
      if (url.pathname === '/api/marketplace' && method === 'GET') return json({ stores: [], products: [] })
      if (/^\/api\/storefront\/[A-Za-z0-9-]+\/?$/.test(url.pathname) && method === 'GET') {
        return json({ store: state.store, products: state.products })
      }
      return json({ error: 'Fixture route or method is not allowed' }, 403)
    }

    if (url.origin !== target) return json({ error: 'Fixture origin is not allowed' }, 403)
    if (url.pathname === '/auth/signup') return authPage(api, 'signup')
    if (url.pathname === '/auth/login') return authPage(api, 'login')
    if (url.pathname === '/app/overview') return overviewPage(api)
    if (url.pathname === '/app/products') return productsPage(api)
    if (url.pathname === '/marketplace') return html('<h1>QuickCart Fixture Marketplace</h1><p>Public fixture products only.</p>')
    if (url.pathname.startsWith('/store/')) return storefrontPage()
    if (url.pathname === '/') return html('<h1>QuickCart fixture storefront</h1><p>Selling online, simplified. This is an isolated test.</p><a href="/auth/signup">Sign up</a><a href="/marketplace">Marketplace</a>')
    return json({ error: 'Fixture page not found' }, 404)
  }

  return {
    runId, target, api, credentials, otp, state, requests,
    fetchBuffer,
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
  }
}

/**
 * Run the complete seller journey against the isolated fixture. No environment
 * credentials, OTP file, network service, or live QuickCart account is needed.
 */
export async function runQuickCartFixtureJourney(options = {}) {
  const fixture = createQuickCartFixture(options)
  const outputDirectory = path.resolve(options.outputDirectory || path.join('.cache', 'quickcart-fixture', fixture.runId))
  const scratchDirectory = path.join(outputDirectory, 'scratch')
  const screenshotDirectory = path.join(outputDirectory, 'screenshots')
  await fs.mkdir(outputDirectory, { recursive: true })
  const store = {
    saveExplorerScreenshot: async (_jobId, pageId, filePath) => {
      const destination = path.join(screenshotDirectory, `${pageId}.png`)
      await fs.mkdir(screenshotDirectory, { recursive: true })
      await fs.copyFile(filePath, destination)
      return { url: `screenshots/${pageId}.png`, size: (await fs.stat(destination)).size }
    },
  }
  const input = {
    mode: 'quickcart-seller', apiOrigin: fixture.api, viewport: 'desktop', includeImages: true,
    createStore: true, createProduct: true, createVideo: false,
    storeName: options.storeName || `Fixture Test Store ${fixture.runId}`,
    storeSlug: options.storeSlug || `fixture-test-${fixture.runId}`,
    productName: options.productName || `Fixture Test Product ${fixture.runId}`,
    productDescription: 'Fixture only; no order or payment.',
    productPrice: 100, productStock: 2, durationSec: 6,
  }
  const job = {
    id: `fixture-${fixture.runId}`, kind: 'explore', url: `${fixture.target}/`, input,
    authorizedOrigins: [fixture.target, fixture.api],
  }
  const report = await runQuickCartJourney(job, {
    directory: scratchDirectory, cleanup: true, store,
    fetchBuffer: fixture.fetchBuffer, lookupFn: fixture.lookupFn,
    credentials: fixture.credentials,
    otpProvider: async () => fixture.otp,
  })
  report.mode = 'fixture'
  report.fixture = true
  report.liveAccount = false
  report.warnings = [
    ...(report.warnings || []),
    'Isolated fixture only: all account, OTP, store, and product data is dummy in-memory test data; no live QuickCart account was accessed.',
  ]
  const reportPath = path.join(outputDirectory, 'report.json')
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2), { mode: 0o600 })
  const result = {
    report, reportPath, outputDirectory,
    requests: fixture.requests.map((request) => ({ ...request })),
    state: { verified: fixture.state.verified, store: fixture.state.store, products: fixture.state.products },
    videoPath: null, captionsPath: null,
  }

  if (options.createVideo) {
    // Optional CPU rendering uses the same existing renderer as production.
    // It is off by default so a tester needs only Chromium, not FFmpeg/Phonon.
    try {
      const [{ quickCartRenderJob }, { renderCpuJob }, { VercelJobStore }] = await Promise.all([
        import('../daemon.js'), import('./render.js'), import('./store.js'),
      ])
      const videoStore = new VercelJobStore({ localDir: path.join(outputDirectory, 'video-store') })
      const renderJob = quickCartRenderJob({ ...job, input: { ...input, createVideo: true } }, report)
      await videoStore.put(renderJob)
      const rendered = await renderCpuJob(renderJob, { store: videoStore })
      result.videoPath = rendered.outputPath || null
      result.captionsPath = rendered.captionsPath || null
    } catch (error) {
      if (error && typeof error === 'object') error.reportPath = reportPath
      throw error
    }
  }
  return result
}
