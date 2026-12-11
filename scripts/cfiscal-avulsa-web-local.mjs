#!/usr/bin/env node
// Navegador local, somente loopback e PostgreSQL descartável. Nunca em Vercel/produção.
import { readFile } from 'node:fs/promises';
import { dirname,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createCfiscalLabWeb,createDefaultCfiscalLabIdentity } from '../src/lib/cfiscal/avulsa/cfiscal-lab-web.mjs';
if(process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED!=='true')throw Error('Defina CFISCAL_AVULSA_WEB_LAB_ENABLED=true explicitamente.');
const url=process.env.CFISCAL_AVULSA_LAB_PG_URL;
if(!url||!['127.0.0.1','localhost','::1'].includes(new URL(url).hostname))throw Error('PostgreSQL local descartável obrigatório.');
const pool=new Pool({connectionString:url,max:5});
const schema=await readFile(resolve(dirname(fileURLToPath(import.meta.url)),'../tests/integration/fixtures/cfiscal-avulsa-postgres.sql'),'utf8');
await pool.query(schema);
const bankApproved=new Set(),mailbox=[];
const app=await createCfiscalLabWeb({pool,identity:createDefaultCfiscalLabIdentity(),bankApproved,mailbox,port:Number(process.env.CFISCAL_LAB_PORT??0)});
console.log('CFiscal demo web local:',app.baseUrl);
console.log('Contas de teste: cliente@example.invalid / synthetic-password-01 | outro@example.invalid / synthetic-password-02');
console.log('Pagamentos não são confirmados pelas rotas web. Sem PSP real. Execute os testes HTTP para simular confirmação isolada.');
for(const name of ['SIGINT','SIGTERM'])process.once(name,async()=>{await app.close();await pool.end();process.exit(0)});
