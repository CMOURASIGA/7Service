import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  const origin = 'http://127.0.0.1:3499';
  let calculations = 0;
  let checks = 0,
    wakes = 0,
    buys = 0;
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (!req.url().startsWith(origin + '/')) return route.abort();
    if (req.url() === origin + '/api/cfiscal/consulta')
      return ++calculations === 1
        ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({ json: { cnpj: '0'.repeat(14), cbs: 1, ibs: 2 } });
    if (req.url() !== origin + '/api/cfiscal/pix') return route.continue();
    const { action } = req.postDataJSON();
    if (action === 'wake') {
      wakes++;
      return wakes === 1
        ? route.fulfill({ status: 503, json: { ready: false, status: 'warming' } })
        : route.fulfill({ json: { ready: true, status: 'ready' } });
    }
    if (action === 'buy') buys++;
    const [status, value] = [
      [403, 'inactive'],
      [503, 'unavailable'],
      [200, 'eligible'],
      [200, 'ready'],
    ][checks++];
    return route.fulfill({ status, json: { status: value } });
  });
  await page.goto(origin + '/cfiscal');
  assert.equal(page.url(), origin + '/cfiscal/consulta');
  await page.getByLabel('E-mail').fill('synthetic@example.invalid');
  await page.getByLabel('CNPJ', { exact: true }).fill('0'.repeat(14));
  const check = page.getByRole('button', { name: 'Verificar acesso', exact: true });
  const pix = page.getByText('Exibir Pix de R$ 15');
  await check.click();
  await page.getByText(/não está habilitado/).waitFor();
  await check.click();
  await page.getByText(/Falha no serviço\./).waitFor();
  await check.click();
  await page.getByText(/CNPJ autorizado/).waitFor();
  assert.equal(await pix.count(), 0);
  await pix.waitFor({ timeout: 12500 });
  assert.equal(wakes, 2);
  await check.click();
  await page.getByText('Acesso confirmado').waitFor();
  assert.equal(await pix.count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const input of await page.locator('form input[name]').all()) await input.fill('1');
  await page.getByRole('button', { name: /Calcular sem/ }).click();
  await page.getByText(/Falha na consulta fiscal/).waitFor();
  await page.getByRole('button', { name: /Calcular sem/ }).click();
  await page.getByText(/CBS .*1,00.*IBS .*2,00/).waitFor();
  assert.equal(calculations, 2);
  assert.equal(buys, 0);
  console.log({ wakes, checks, buys, syntheticCalculations: calculations });
} finally {
  await browser.close();
}
