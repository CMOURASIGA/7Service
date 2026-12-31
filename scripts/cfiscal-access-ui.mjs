import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  const origin = 'http://127.0.0.1:3499';
  let licensed = false;
  const qr =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAASIAAAEiAQMAAABncE31AAAABlBMVEX///8AAABVwtN+AAAACXBIWXMAAAPoAAAD6AG1e1JrAAABLklEQVRoge2YSw6DMAxELXGAHImr+0gcAGkqO6aB0paNzaKd2RCStxrLn0SEoiiK+h8htIrMywRo23aUVLUT6p+2CrBM8NX+gJQUOtEsGp3yX1thJaU3OiGWHRErUrjVCdj2dRyVFNKckK0yqXhXuKhfSkqynAgZ5ehF3wapNCeGvp0NkcpzAjEDATLbOGorDxOpVu8Eoij1/3kkC6lqJ9QAP3tWJo8VqVbthPhOXAAsJ5xaXkvTTCrfCUQLfk6iPhK9v/2ClGQ6ceoPLm8Nu7MhUnlOIBQpEl1h8KRQ54T2kGyDkKPn6CmpCifa9uoT46h3hVOEGqlCJxA5MfXs+PwmOpHSZCfk+PRDSuqdEFO/ANhzs98HDqlBqsqvUGRHB86VKUQKiU5QFEVRv64HCuHXAIvDBTMAAAAASUVORK5CYII=';
  let calculations = 0;
  let checks = 0,
    wakes = 0,
    buys = 0;
  await page.route('**/*', async (route) => {
    const req = route.request();
    assert(!req.postData()?.includes('PRIVATE_XML_MARKER'));
    if (!req.url().startsWith(origin + '/')) return route.abort();
    if (req.url() === origin + '/api/cfiscal/consulta' && req.postDataJSON().motor === 'simples') {
      const f = req.postDataJSON();
      assert.equal(f.activity, '09');
      assert.equal(f.cbs, '2.39');
      assert.equal(f.ibs, '0.03');
      assert.equal(f.base, '10000.00');
      return route.fulfill({ json: { cnpj: f.cnpj, cbs: '239.00', ibs: '3.00' } });
    }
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
    if (action === 'area')
      return licensed && req.postDataJSON().cnpj === '0'.repeat(14)
        ? route.fulfill({ json: { status: 'ready', cnpj: '0'.repeat(14) } })
        : route.fulfill({ status: 403, json: { status: 'restricted' } });
    if (action === 'buy') buys++;
    const [status, value] = [
      [403, 'inactive'],
      [503, 'unavailable'],
      [200, 'eligible'],
      [200, 'pending'],
    ][checks++];
    return route.fulfill({
      status,
      json: { status: value, ...(value === 'pending' ? { qr, pix: 'synthetic' } : {}) },
    });
  });
  await page.goto(origin + '/cfiscal/area?paid=true');
  await page.getByText(/Verifique o acesso ao CNPJ/).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Planejar 2027' }).count(), 0);
  const calc = page.getByText('Calcular IBS e CBS');
  assert.equal(await calc.count(), 0);
  await page.goto(origin + '/cfiscal');
  assert.equal(page.url(), origin + '/cfiscal/consulta');
  await page.getByLabel('E-mail').fill('synthetic@example.invalid');
  await page.getByLabel('CNPJ', { exact: true }).fill('0'.repeat(14));
  const check = page.getByRole('button', { name: 'Verificar acesso', exact: true });
  const pix = page.getByText('Exibir Pix', { exact: true });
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
  await page.getByAltText(/QR Code do Pix/).evaluate((img) => img.decode());
  assert.equal(await page.getByLabel('Pix copia e cola').inputValue(), 'synthetic');
  assert.equal(await calc.count(), 0);
  licensed = true;
  await page.getByText('Pagamento aprovado').waitFor({ timeout: 15000 });
  assert.equal(await calc.count(), 0);
  assert.equal(await page.locator('textarea').count(), 0);
  await page.getByRole('button', { name: 'Acessar CFiscal' }).click();
  await page.getByRole('heading', { name: 'Planejar 2027' }).waitFor();
  await page.getByText(/O regime de caixa no Simples termina em 1º de janeiro de 2027/).waitFor();
  await page.getByText(/o destaque documental de IBS e CBS é teste/).waitFor();
  assert.equal(await page.getByText(/orientações oficiais divergentes/).count(), 0);
  const buysBeforePlanning = buys;
  await page.getByLabel('Receita projetada por mês (R$)').fill('20.000,00');
  await page.getByLabel('Custos e despesas sem folha e tributos por mês (R$)').fill('12.34,56');
  await page.getByRole('button', { name: 'Projetar 2027' }).click();
  await page.getByText('Corrija os campos destacados antes de projetar.').waitFor();
  assert.equal(
    await page.getByRole('heading', { name: 'Relatório do cenário de 2027' }).count(),
    0,
  );
  assert.equal(
    await page
      .getByLabel('Custos e despesas sem folha e tributos por mês (R$)')
      .getAttribute('aria-invalid'),
    'true',
  );
  await page.getByLabel('Receita projetada por mês (R$)').fill('20000');
  await page.getByLabel('Custos e despesas sem folha e tributos por mês (R$)').fill('8.000,00');
  await page.getByLabel('Folha e encargos por mês (R$)').fill('4000');
  await page.getByRole('button', { name: 'Projetar 2027' }).click();
  await page.getByText(/Confirme o regime e o percentual total/).waitFor();
  await page.getByLabel('Regime previsto para a projeção').selectOption('das');
  await page
    .getByLabel('Percentual total para reserva tributária (%)', { exact: true })
    .fill('100');
  await page.getByRole('button', { name: 'Projetar 2027' }).click();
  await page.getByText(/Informe percentual entre 0 e 99,99/).waitFor();
  assert.equal(
    await page.getByRole('heading', { name: 'Relatório do cenário de 2027' }).count(),
    0,
  );
  await page.locator('[aria-describedby=base-rate-error]').fill('10');
  await page.getByText('Ajustar um mês com receita ou despesas diferentes').click();
  await page.getByLabel('Custos e despesas sem folha e tributos deste mês (R$)').fill('1.234');
  await page.getByRole('button', { name: 'Projetar 2027' }).click();
  await page.getByText(/Corrija os campos destacados antes de projetar/).waitFor();
  await page.getByLabel('Custos e despesas sem folha e tributos deste mês (R$)').fill('8.000,00');
  await page.getByRole('button', { name: 'Projetar 2027' }).click();
  await page.getByText('Total para reservar').waitFor();
  await page.getByText(/A reserva financeira acima usa apenas os percentuais informados/).waitFor();
  assert.match(await page.getByText('Total para reservar').locator('..').innerText(), /24\.000,00/);
  if (process.env.REPORT_PATH)
    await page.pdf({ path: process.env.REPORT_PATH, format: 'A4', printBackground: true });
  assert.equal(buys, buysBeforePlanning);
  const openNote = () => page.getByRole('button', { name: 'Conferir nota ou XML' }).click();
  await openNote();
  const guide = page.getByText('Ver minha orientação');
  const entry = page.getByText('Analisar operação');
  await entry.waitFor();
  await page.locator('[name=date]').fill('2027-04');
  await page.locator('[name=price]').fill('1.234');
  await page.locator('[name=cost]').fill('75');
  await entry.click();
  await page.getByText(/Informe um preço válido maior que zero/).waitFor();
  await page.locator('[name=price]').fill('100');
  await page.locator('[name=cost]').fill('75');
  await page.locator('[name=count]').fill('4');
  await entry.click();
  await page.getByText(/400,00.*100,00/).waitFor();
  await page.getByText('Outra operação').click();
  await page.locator('[name=date]').fill('2027-04');
  await page.locator('[name=price]').fill('1.500,00');
  await page.locator('[name=cost]').fill('500,00');
  await entry.click();
  await page.getByText(/Preço menos custo direto.*1.000,00/).waitFor();
  await page.getByText('Outra operação').click();
  const xml =
    '<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe><nNFSe>1</nNFSe><emit><CNPJ>00000000000000</CNPJ><xNome>PRIVATE_XML_MARKER</xNome></emit><IBSCBS><valores><vBC>100.00</vBC></valores><totCIBS><gIBS><gIBSUFTot><vIBSUF>1.00</vIBSUF></gIBSUFTot><gIBSMunTot><vIBSMun>0.20</vIBSMun></gIBSMunTot><vIBSTot>1.30</vIBSTot></gIBS></totCIBS></IBSCBS></infNFSe></NFSe>';
  const upload = (content) =>
    page.locator('input[type=file]').setInputFiles({
      name: 'synthetic.xml',
      mimeType: 'application/xml',
      buffer: Buffer.from(content),
    });
  const service = xml
    .replace(
      '<IBSCBS>',
      '<DPS><infDPS><dCompet>2027-03-15</dCompet><prest><regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest><serv><cServ><cNBS>115025000</cNBS></cServ></serv><IBSCBS><valores><trib><gIBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib></gIBSCBS></trib></valores></IBSCBS></infDPS></DPS><IBSCBS>',
    )
    .replace('100.00', '200.00');
  const sn = service
    .replace('2027-03-15', '2027-03-15')
    .replace('200.00', '10000.00')
    .replace(
      '<opSimpNac>1</opSimpNac>',
      '<opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regApIBSCBSSN>1</regApIBSCBSSN>',
    );
  await upload(sn);
  await page.getByRole('combobox').selectOption('outside');
  await page.getByText(/No híbrido/).waitFor();
  assert.equal(await page.getByText('Calcular no Simples').count(), 0);
  await page.getByRole('combobox').selectOption('inside');
  await page.getByText(/Tabela de Alíquotas Efetivas do Simples Nacional do PGDAS/).waitFor();
  await page.getByRole('checkbox').check();
  await page.locator('[name=cbs]').fill('2,39');
  await page.locator('[name=ibs]').fill('0,03');
  await page.getByText('Calcular no Simples').click();
  await page.getByText(/RTC Simples.*239,00.*3,00.*242,00/).waitFor();
  await page.getByText('Outra operação').click();
  await upload(service.replace('2027-03-15', '2027-02-28'));
  await page
    .getByRole('main')
    .getByText(/o destaque documental de IBS e CBS é teste/)
    .waitFor();
  await page.getByText(/Projeção automática indisponível/).waitFor();
  await page.getByText('Outra operação').click();
  await upload(service);
  await page.getByText(/Sem confirmação/).waitFor();
  await page.getByRole('checkbox').check();
  await page.getByText(/Simulação local.*20,80.*0,20/).waitFor();
  assert.equal(calculations, 0);
  await page.getByText('Outra operação').click();
  await upload(service.replace('2027-03-15', '2028-01-15'));
  await page.getByText(/Projeção automática indisponível/).waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 0);
  await page.getByText('Outra operação').click();
  await upload(xml.replace('00000000000000', '11111111111111'));
  await page.getByText('Confira se é uma NFS-e', { exact: false }).waitFor();
  assert.equal(await page.getByText(/Divergência de/).count(), 0);
  await upload('<!DOCTYPE NFSe>' + xml);
  await page.getByText('Confira se é uma NFS-e', { exact: false }).waitFor();
  await upload(xml);
  await page.getByText(/Divergência de .*0,10/).waitFor();
  await page.getByText(/Dados ausentes.*CBS/).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByText('Conferir no motor RTC').click();
  await calc.waitFor();
  assert.equal(await page.locator('[name=base]').inputValue(), '100.00');
  await page.getByText('Voltar à operação').click();
  await page.getByText(/Divergência de/).waitFor();
  await page.reload();
  await openNote();
  await entry.waitFor();
  assert.equal(await page.getByText(/Divergência de/).count(), 0);
  assert.equal(page.url(), origin + '/cfiscal/area');
  assert.equal(await calc.count(), 0);
  for (const simple of [true, false]) {
    if (!simple) {
      await page.reload();
      await openNote();
    }
    await page.getByText(/Orientação por regime/).click();
    await guide.waitFor();
    for (const [index, value] of (simple ? ['1', '1', '1', '1'] : ['2', '2', '3', '4']).entries())
      await page.getByRole('main').locator('select').nth(index).selectOption(value);
    if (simple) await page.getByRole('radio', { name: 'Ainda não confirmei', exact: true }).check();
    await guide.click();
    await page.getByText('Notas fiscais em 2027').waitFor();
    await page.getByText('O que preparar para 2028').waitFor();
    await page.getByText(simple ? /comprovante da opção/ : /confirmação do regime/).waitFor();
    await page.getByText(simple ? /utilize o Emissor Nacional/ : /NF-e ou NFC-e/).waitFor();
    assert.equal(await calc.count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(calculations, 0);
  }
  await page.reload();
  await openNote();
  await entry.waitFor();
  await upload(xml);
  await page.getByText('Conferir no motor RTC').click();
  await calc.waitFor();
  assert.equal(await page.getByLabel(/CNPJ liberado/).inputValue(), '0'.repeat(14));
  await page.getByText('Motor fiscal pronto').waitFor();
  assert.equal(await pix.count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const input of await page.locator('form input[name]').all()) await input.fill('1');
  await page.locator('[name=moment]').fill('2027-02-28T12:00:00-03:00');
  await page.getByRole('button', { name: /Calcular sem/ }).click();
  await page.getByText(/Falha na consulta fiscal/).waitFor();
  await page.getByRole('button', { name: /Calcular sem/ }).click();
  await page.getByText(/CBS .*1,00.*IBS .*2,00/).waitFor();
  await page.getByText(/CALCULADO.*RTC menos XML.*0,70/).waitFor();
  await page
    .getByRole('status')
    .getByText(/destaque de teste, sem incidência ou recolhimento/)
    .waitFor();
  assert.equal(calculations, 2);
  licensed = false;
  await page.reload();
  await page.getByText(/Acesso não confirmado/).waitFor();
  assert.equal(await calc.count(), 0);
  assert.equal(buys, 0);
  console.log({ wakes, checks, buys, syntheticCalculations: calculations });
} finally {
  await browser.close();
}
